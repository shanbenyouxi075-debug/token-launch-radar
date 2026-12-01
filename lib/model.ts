// Token Launch Radar — the model. One sealed snapshot in, one ranked board out.
//
// The board ranks every protocol that records no token yet and is not a wrapped, staked or bridged
// product of one that already trades. The watchlist in the snapshot is the floor: its 40 slugs are
// always on the board. The same screen the house draws at its $50M floor is drawn here at no floor,
// so the board carries the whole clean pre-token population of the snapshot (198 protocols here).
//
// Implied value is built only from the snapshot's own figures:
//
//   implied = TVL x category multiple x growth multiplier x maturity multiplier
//
// - category multiple: what the market already pays for a token, per dollar of TVL, in this
//   protocol's own category. Comps are the snapshot's launched protocols (a recorded market cap,
//   CEX excluded: an exchange's token prices the exchange, not a launch). Each comp's ratio is
//   capped at 3.0 before any median is taken, so one micro-cap comp cannot price a whole
//   category. The multiple is the category's median market-cap/TVL ratio, shrunk toward the
//   global median by the comp count:
//   multiple = (n x category median + 6 x global median) / (n + 6), held inside [0.03, 2.50].
//   A category with no comps takes the global median.
// - growth multiplier: 1 + clamp(change_7d, -50, +100) / 250, so +10% of seven-day TVL growth
//   adds 4% of value and a halving week costs 20%. An unreported change counts as 0.
// - maturity multiplier: 0.72 + 0.28 x min(age_days, 1825) / 1825 — five years of running with
//   no token saturates it. A protocol with no recorded start date takes the multiplier at the
//   median age of the board's dated protocols: unknown is priced as typical, never as better
//   than a young protocol whose date is known.
//
// No protocol's name is ever special-cased: one function scores every row, and every row carries
// its own arithmetic so a reader can check it. The program never reads the clock or a random
// source; ages are counted from the snapshot's own as_of date, so two runs write the same bytes.

/** One protocol of the sealed snapshot: exactly the ten fields the input carries. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** The model's stated constants. The dashboard's method view prints these same numbers. */
export const MODEL = {
  version: 'launch-radar-3',
  shrinkage_k: 6,
  ratio_cap: 3,
  multiple_min: 0.03,
  multiple_max: 2.5,
  growth_floor: -50,
  growth_cap: 100,
  growth_divisor: 250,
  maturity_base: 0.72,
  maturity_span: 0.28,
  maturity_days: 1825,
};

/** Why a snapshot cannot be scored. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const bySlugAsc = (a: Protocol, b: Protocol): number => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** Whole days from listed_at to the snapshot's as_of, or null when no start date is recorded. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// ------------------------------------------------------------------ selection

/** DefiLlama's version marker: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked or bridged product of a traded token, or an exchange. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Names that begin with an exchange's name are that exchange's product, not a launch candidate. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

const wholeWord = (name: string, word: string): boolean => new RegExp(`\\b${word}\\b`, 'i').test(name);

/** Records no token: no market cap, no CoinGecko id, no ticker. */
export function recordsNoToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A wrapped, staked or bridged product of a traded token, or an exchange's own product. */
export function isProductOfTraded(p: Protocol): boolean {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
  if (wholeWord(p.name, 'wrapped') || wholeWord(p.name, 'staked') || wholeWord(p.name, 'staking')) return true;
  return EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e));
}

/**
 * The board's population: every protocol that records no token, is not versioned and is not a
 * product of a traded token — the watchlist's own rule with the size floor removed. The snapshot
 * carries no parentProtocol field, so a below-floor product whose parent is invisible here can
 * survive this screen; the method view says so rather than hiding it.
 */
export function isCleanPreToken(p: Protocol): boolean {
  return recordsNoToken(p) && !VERSIONED.test(p.name) && !isProductOfTraded(p);
}

// ------------------------------------------------------------------ comps

/** One category's comp row: how many launched protocols, their median ratio, the shrunk multiple. */
export interface CategoryRate {
  category: string;
  comps: number;
  median_ratio: number | null;
  multiple: number;
}

/** The comp set: launched protocols with a recorded market cap, CEX set aside. */
export function compSet(snapshot: Snapshot): Protocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0 && p.category !== 'CEX');
}

function median(sorted: number[]): number {
  const n = sorted.length;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/** Every category's multiple, from the comps, plus the global median they shrink toward. */
export function categoryRates(snapshot: Snapshot): { rates: Map<string, CategoryRate>; globalMedian: number; compCount: number } {
  const comps = compSet(snapshot);
  const ratio = (p: Protocol): number => Math.min(p.mcap_usd! / p.tvl_usd, MODEL.ratio_cap);
  const all = comps.map(ratio).sort((a, b) => a - b);
  const globalMedian = all.length > 0 ? median(all) : 0;
  const groups = new Map<string, number[]>();
  for (const p of comps) {
    const key = p.category ?? 'Uncategorised';
    const arr = groups.get(key);
    if (arr === undefined) groups.set(key, [ratio(p)]);
    else arr.push(ratio(p));
  }
  const rates = new Map<string, CategoryRate>();
  for (const [category, ratios] of groups) {
    ratios.sort((a, b) => a - b);
    const med = median(ratios);
    const shrunk = (ratios.length * med + MODEL.shrinkage_k * globalMedian) / (ratios.length + MODEL.shrinkage_k);
    rates.set(category, {
      category,
      comps: ratios.length,
      median_ratio: round4(med),
      multiple: round4(Math.min(MODEL.multiple_max, Math.max(MODEL.multiple_min, shrunk))),
    });
  }
  return { rates, globalMedian, compCount: comps.length };
}

/** The multiple for one protocol's category; a category with no comps takes the global median. */
function rateFor(rates: Map<string, CategoryRate>, globalMedian: number, category: string | null): CategoryRate {
  const found = rates.get(category ?? 'Uncategorised');
  if (found !== undefined) return found;
  return { category: category ?? 'Uncategorised', comps: 0, median_ratio: null, multiple: round4(Math.min(MODEL.multiple_max, Math.max(MODEL.multiple_min, globalMedian))) };
}

// ------------------------------------------------------------------ value

/** The full arithmetic of one protocol's implied value, kept so the row can show its own work. */
export interface ValueBreakdown {
  category: string;
  category_comps: number;
  category_median_ratio: number | null;
  category_multiple: number;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  age_days: number | null;
  implied_value_usd: number;
}

/** The maturity multiplier at a given age in days; five years of no-token running saturates it. */
export function maturityForAge(age: number): number {
  return MODEL.maturity_base + (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_span;
}

/** Score one protocol. The same function scores every row; nothing is keyed on a name. */
export function impliedValue(
  p: Protocol,
  asOf: string,
  rates: Map<string, CategoryRate>,
  globalMedian: number,
  unknownMaturity: number,
): ValueBreakdown {
  const rate = rateFor(rates, globalMedian, p.category);
  const rawGrowth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const growthPct = Math.min(MODEL.growth_cap, Math.max(MODEL.growth_floor, rawGrowth));
  const growthMult = 1 + growthPct / MODEL.growth_divisor;
  const age = ageDays(asOf, p.listed_at);
  const maturityMult = age === null ? unknownMaturity : maturityForAge(age);
  const implied = Math.max(1, Math.round(p.tvl_usd * rate.multiple * growthMult * maturityMult));
  return {
    category: rate.category,
    category_comps: rate.comps,
    category_median_ratio: rate.median_ratio,
    category_multiple: rate.multiple,
    growth_pct: round4(growthPct),
    growth_multiplier: round4(growthMult),
    maturity_multiplier: round4(maturityMult),
    age_days: age,
    implied_value_usd: implied,
  };
}

// ------------------------------------------------------------------ farm plans

/** Gas money for one on-chain action, by the chain the position starts on. */
const GAS_TIERS: { chains: string[]; usd: number; label: string }[] = [
  { chains: ['Ethereum'], usd: 9, label: 'high-fee mainnet' },
  { chains: ['Solana'], usd: 0.05, label: 'near-zero fees' },
  { chains: ['Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Mode', 'Taiko', 'Metis', 'Boba'], usd: 0.25, label: 'low-fee L2' },
  { chains: ['BSC', 'Polygon', 'Avalanche', 'Fantom', 'Tron', 'Gnosis', 'Celo', 'Moonbeam', 'Cronos', 'Near', 'Aptos', 'Sui'], usd: 0.35, label: 'low-fee chain' },
];
const GAS_DEFAULT = { usd: 1.5, label: 'mid-fee chain' };

/** The gas tier of one chain, for the method view's table and the plans' costs. */
export function gasFor(chain: string | undefined): { usd: number; label: string } {
  if (chain === undefined) return GAS_DEFAULT;
  for (const tier of GAS_TIERS) if (tier.chains.includes(chain)) return { usd: tier.usd, label: tier.label };
  return GAS_DEFAULT;
}

/** Position capital by TVL band: a meaningful but survivable ticket at each size. */
function capitalFor(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 150;
  if (tvl >= 10_000_000) return 100;
  return 50;
}

/** Weeks of visible history a plan builds, by the protocol's age: younger boards ask for more. */
function weeksFor(age: number | null): number {
  if (age === null) return 8;
  if (age < 180) return 10;
  if (age < 365) return 8;
  return 6;
}

const money = (n: number): string => (n < 1 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`);

/** The two working actions of a plan, in the category's own terms. */
function actionsFor(category: string | null): { core: string; second: string } {
  const c = (category ?? '').toLowerCase();
  if (c.includes('uncollateralized') || c === 'lending')
    return { core: 'Supply USDC as collateral in its main lending market', second: 'Borrow a small amount against the position, hold it a day, and repay it in full' };
  if (c.includes('lending'))
    return { core: 'Supply USDC as collateral in its main lending market', second: 'Borrow a small amount against the position, hold it a day, and repay it in full' };
  if (c.includes('cdp') || c.includes('stablecoin'))
    return { core: 'Deposit collateral and mint its stablecoin against the position', second: 'Add the minted stablecoin to a liquidity pool so it circulates' };
  if (c.includes('dex'))
    return { core: 'Add liquidity to its highest-volume trading pair', second: 'Make one small swap in each direction through the same pool' };
  if (c.includes('derivative') || c.includes('option'))
    return { core: 'Deposit margin and open one small hedged position', second: 'Adjust or roll the position once so the account shows two-sided activity' };
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged'))
    return { core: 'Deposit into its main yield vault', second: 'Claim and redeposit the rewards once, so compounding is on the record' };
  if (c.includes('curator') || c.includes('allocator') || c.includes('collateral'))
    return { core: 'Allocate into one of its curated vaults', second: 'Move a small part of the position to a second vault it curates' };
  if (c.includes('rwa') || c.includes('btc'))
    return { core: 'Mint or deposit into its yield-bearing product and take the receipt asset', second: 'Hold the receipt asset in the same wallet and make one small top-up deposit' };
  if (c.includes('prediction'))
    return { core: 'Fund the account and take one small position in an active market', second: 'Settle a finished market and take a position in the next one' };
  if (c.includes('insurance'))
    return { core: 'Buy a small cover policy on a position you actually hold', second: 'Renew or extend the cover once before it lapses' };
  if (c.includes('payment') || c.includes('card'))
    return { core: 'Activate the account or card and route one real payment through it', second: 'Make one payment a week so the usage history is continuous' };
  if (c.includes('launchpad'))
    return { core: 'Register for the next sale round and complete its participation steps', second: 'Take part in one allocation round, however small the fill' };
  if (c.includes('index'))
    return { core: 'Mint a small position in its main index product', second: 'Rebalance or top up the index position once' };
  if (c.includes('otc'))
    return { core: 'Complete one small trade through its marketplace', second: 'Complete a second trade on a different day' };
  if (c.includes('privacy'))
    return { core: 'Make one shielded deposit through its privacy pool', second: 'Make one shielded withdrawal to a fresh address after a delay' };
  if (c.includes('ai'))
    return { core: 'Stake or deposit into its main product', second: 'Use one of its agent or compute services with the staked balance' };
  if (c.includes('cedefi'))
    return { core: 'Deposit into its main earn product', second: 'Move a small part into a second earn product it offers' };
  return { core: 'Deposit into its main product and switch on its core feature', second: 'Make one more core interaction (a deposit, a vote or a claim) on a later day' };
}

/** Keep a step inside the gate's 20..600 characters without cutting a word in half where avoidable. */
function fitStep(s: string): string {
  if (s.length <= 600) return s;
  const cut = s.slice(0, 596);
  const at = cut.lastIndexOf(' ');
  return `${at > 400 ? cut.slice(0, at) : cut}...`;
}

type GrowthBand = 'rising' | 'falling' | 'flat' | 'unreported';
type AgeBand = 'young' | 'established' | 'veteran' | 'unknown';

/** Which way the week's TVL moved, in bands wide enough that noise stays flat. */
function growthBand(change: number | null): GrowthBand {
  if (change === null) return 'unreported';
  if (change > 2) return 'rising';
  if (change < -2) return 'falling';
  return 'flat';
}

/** How long the protocol has been running, in bands the plan's wording follows. */
function ageBand(age: number | null): AgeBand {
  if (age === null) return 'unknown';
  if (age < 180) return 'young';
  if (age < 730) return 'established';
  return 'veteran';
}

const signedPct = (n: number): string => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
const shareText = (share: number): string => (share >= 10 ? share.toFixed(0) : share.toFixed(1));

/** One protocol's farm plan: the steps, plus the figures the board summarises. */
export interface FarmPlan {
  steps: string[];
  ticket_usd: number;
  weeks: number;
  gas_usd: number;
  total_gas_usd: number;
}

/**
 * One protocol's farm plan: six steps, each with its cost and its time. The plan is a function of
 * the protocol's own record — its category writes the actions, its first chain sets the gas, its
 * TVL sets the ticket, its age sets the calendar, and the week's TVL direction and the protocol's
 * age band steer the setup, the weekly rhythm, the hold and the watch — never of its name. Every
 * plan states its total gas and that total as a share of its ticket, and flags a plan whose
 * per-action gas runs to a tenth or more of the ticket. In each step, hands-on work and elapsed
 * time are stated apart.
 */
export function farmPlan(p: Protocol, age: number | null): FarmPlan {
  const chain = p.chains[0];
  const chainName = chain ?? 'its main chain';
  const gas = gasFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const weeks = weeksFor(age);
  const { core, second } = actionsFor(p.category);
  const gasText = money(gas.usd);
  const gBand = growthBand(p.change_7d);
  const aBand = ageBand(age);
  const years = age === null ? 0 : Math.floor(age / 365);
  // Gas actually spent: the two working actions once each, plus one interaction a week.
  // The setup funding is moved, not spent, and the weekly check costs nothing.
  const totalGas = Math.round(gas.usd * (2 + weeks) * 100) / 100;
  const gasShare = (totalGas / capital) * 100;

  const setupTail =
    aBand === 'young'
      ? ` ${p.name} has only ${age!} days of recorded history, so early, ordinary wallets are the ones a launch can still count — make this wallet before anything else on ${chainName}.`
      : aBand === 'veteran'
        ? ` ${p.name} has run about ${years} years with no token; long-quiet boards reward wallets whose history is long and boring, so keep this wallet dedicated to it alone.`
        : aBand === 'unknown'
          ? ` No start date is recorded for ${p.name}, so start the clock now: from here on, this wallet's own history is the record that counts.`
          : ` Use this wallet for ${p.name} and nothing speculative: a clean, single-purpose history is what a tally reads best.`;

  const weeklyTail =
    gBand === 'rising'
      ? ` TVL is climbing (${signedPct(p.change_7d!)} in seven days); while it does, consistency reads better than size — keep the weekly amount the same even if the board gets busy.`
      : gBand === 'falling'
        ? ` TVL is down ${signedPct(p.change_7d!)} in seven days; do not chase the dip with bigger deposits — a small, identical weekly interaction is the point.`
        : gBand === 'flat'
          ? ` TVL is roughly flat this week (${signedPct(p.change_7d!)}), which is when steady, identical weeks stand out most against one-off visitors.`
          : ` No seven-day change is recorded, so there is no momentum to read — a small, identical weekly interaction is the whole signal.`;

  const holdHead =
    gBand === 'rising'
      ? `Keep the position open for at least ${weeks * 7} days. With TVL growing, tallies and snapshots tend to be taken while the board is hot, and withdrawing mid-run is the costliest exit there is.`
      : gBand === 'falling'
        ? `Keep the position open for at least ${weeks * 7} days even though TVL is falling: leaving during a drawdown is exactly what separates a visitor from a holder in the record.`
        : `Keep the position open for at least ${weeks * 7} days and do not withdraw before a points tally or snapshot can count it.`;

  const perActionShare = (gas.usd / capital) * 100;
  const guard =
    perActionShare >= 10
      ? ` Guard: one action on ${chainName} costs ${gasText}, ${shareText(perActionShare)}% of this ticket — ${
          p.chains.length > 1
            ? 'if that share is too rich, run the same plan from the cheapest chain in its list.'
            : 'if that share is too rich, batch the weekly actions into fewer visits rather than shrinking the ticket.'
        }`
      : '';

  const watchHead =
    aBand === 'veteran'
      ? `After about ${years} years with no token, an announcement can come with little warning: check ${p.name}'s own app and its official announcements weekly and save a screenshot of the balance;`
      : aBand === 'young'
        ? `Check ${p.name}'s own app weekly: young boards usually open a points or rewards page before any token is mentioned, and an early place in that record is the point of starting now. Save a screenshot of the balance each visit;`
        : aBand === 'unknown'
          ? `With no start date on record, the first signal to watch for is a points or rewards page appearing at all: check ${p.name}'s own app weekly and save a screenshot of the balance;`
          : `Check ${p.name}'s own app weekly for a points or rewards page and save a screenshot of the balance;`;

  const steps = [
    `Set up a fresh wallet for ${p.name}, fund it on ${chainName} with about ${money(gas.usd * 8)} of gas money plus the position capital below, and keep the seed phrase offline.${setupTail} Cost: the funding is moved, not spent. Time: about 10 minutes of work.`,
    `${core} with ${money(capital)}. Cost: about ${gasText} of gas on ${chainName} (${gas.label}). Time: about 15 minutes of work.`,
    `${second}. Cost: about ${gasText} of gas. Time: about 10 minutes of work.`,
    `Repeat one small interaction every week for ${weeks} weeks, so the wallet shows a history instead of a single visit.${weeklyTail} Cost: about ${gasText} of gas a week. Time: about 5 minutes of work a week, for ${weeks} weeks.`,
    `${holdHead}${guard} Cost: about ${money(totalGas)} of gas in total across the plan (${shareText(gasShare)}% of the ${money(capital)} ticket); the ticket itself stays deposited. Time: no hands-on work; the position stays open at least ${weeks * 7} days.`,
    `${watchHead} if a token or claim is announced, use only the link the protocol itself publishes, never a link from a comment or a message. Cost: $0. Time: about 5 minutes of work a week.`,
  ];
  return { steps: steps.map(fitStep), ticket_usd: capital, weeks, gas_usd: gas.usd, total_gas_usd: totalGas };
}

// ------------------------------------------------------------------ the board

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'records-no-token';
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: ValueBreakdown;
  farm_steps: string[];
  farm: { ticket_usd: number; weeks: number; total_gas_usd: number };
}

/** A launched protocol, set aside at the market's own value; never ranked with the board. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl: number;
  change_7d: number | null;
  symbol: string | null;
}

/** Everything the dashboard renders, written to data.js by main.ts. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  constants: typeof MODEL;
  watchlist_size: number;
  board_size: number;
  population_size: number;
  live_size: number;
  comp_count: number;
  global_median_ratio: number;
  median_age_days: number;
  maturity_unknown_multiplier: number;
  categories: CategoryRate[];
  gas_tiers: { label: string; usd: number; chains: string[] }[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** Build the board and the dashboard's data from one snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { rates, globalMedian, compCount } = categoryRates(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Protocol>();
  for (const p of snapshot.protocols) if (isCleanPreToken(p)) chosen.set(p.slug, p);
  // The watchlist is the floor: its slugs are on the board even if the screen above would pass one by.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const watch = new Set(snapshot.watchlist);
  // A protocol with no recorded start date is priced at the board's median known age:
  // unknown counts as typical, never as better than a dated young protocol.
  const knownAges = [...chosen.values()]
    .map((p) => ageDays(snapshot.as_of, p.listed_at))
    .filter((a): a is number => a !== null)
    .sort((a, b) => a - b);
  const medianAge = knownAges.length > 0 ? median(knownAges) : 0;
  const unknownMaturity = round4(maturityForAge(medianAge));
  const scored = [...chosen.values()].map((p) => ({ p, v: impliedValue(p, snapshot.as_of, rates, globalMedian, unknownMaturity) }));
  scored.sort((a, b) => b.v.implied_value_usd - a.v.implied_value_usd || b.p.tvl_usd - a.p.tvl_usd || bySlugAsc(a.p, b.p));
  const board: BoardRow[] = scored.map((s, i) => {
    const plan = farmPlan(s.p, s.v.age_days);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'records-no-token' as const,
      on_watchlist: watch.has(s.p.slug),
      age_days: s.v.age_days,
      implied_value_usd: s.v.implied_value_usd,
      model: s.v,
      farm_steps: plan.steps,
      farm: { ticket_usd: plan.ticket_usd, weeks: plan.weeks, total_gas_usd: plan.total_gas_usd },
    };
  });
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || bySlugAsc(a, b))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      mcap_tvl: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
      symbol: p.symbol,
    }));
  const categories = [...rates.values()].sort((a, b) => b.comps - a.comps || (a.category < b.category ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL.version,
    constants: MODEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    population_size: snapshot.protocols.length,
    live_size: live.length,
    comp_count: compCount,
    global_median_ratio: round4(globalMedian),
    median_age_days: medianAge,
    maturity_unknown_multiplier: unknownMaturity,
    categories,
    gas_tiers: [...GAS_TIERS.map((t) => ({ label: t.label, usd: t.usd, chains: t.chains })), { label: GAS_DEFAULT.label, usd: GAS_DEFAULT.usd, chains: ['every other chain'] }],
    rows: board,
    live,
  };
  return { board, radar };
}

// ------------------------------------------------------------------ parsing and the gate

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board fails the gate's board rows, or null: coverage, ranks, order, values, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears on the board twice';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** The dashboard's data as one script: no fetch, no network, the same strings the board carries. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
