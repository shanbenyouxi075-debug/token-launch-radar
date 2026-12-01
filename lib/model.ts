// Token Launch Radar — the model. One sealed snapshot in, one ranked board out.
//
// The board ranks every protocol that records no token yet and is not a wrapped, staked or bridged
// product of one that already trades. The watchlist in the snapshot is the floor: its 40 slugs are
// always on the board. The same screen the house draws at its $50M floor is drawn here at no floor,
// so the board carries the whole clean pre-token population of the snapshot (198 protocols here).
//
// Implied value is fitted, not asserted. The model is a regression on the snapshot's own
// launched protocols (the comps: a recorded positive market cap, TVL > 0, CEX set aside),
// validated by the ladder in lib/fit.ts:
//
//   ln(implied / TVL) = size line (intercept + slope x ln TVL) + the terms validation kept
//
// Terms were offered one at a time — a category level, a seven-day growth slope, an age slope,
// and a meaningless number hashed from the slug — and a term stayed only if it shrank the
// typical miss under both leave-one-out and walk-forward validation by more than the bar the
// meaningless terms set (the 90th percentile of 48 hash variants' gains). On this snapshot the
// size line and the category level cleared the bar; growth, age and the meaningless term did
// not, and the table that shows it ships with the entry. Each row also carries a P25–P75 band
// from the adopted model's leave-one-out residuals. The previous hand-set formula is kept
// below (impliedValue, categoryRates) only so the validation table can score it on the same
// folds as a comparison row.
//
// The fitting, the screen and the farm plans live in dashboard/model.js — one plain script
// that this program loads through lib/shared.ts and the dashboard page loads as-is, so the
// page re-runs the very model that wrote the board. No protocol's name is ever special-cased:
// one function scores every row, and every row carries its own arithmetic so a reader can
// check it. The program never reads the clock or a random source; ages are counted from the
// snapshot's own as_of date, so two runs write the same bytes.

import { FIT, validateAndFit, type FitResult } from './fit.ts';
import { RadarModel, type FarmPlan, type ValueBreakdown } from './shared.ts';

export type { FarmPlan, ValueBreakdown };

/* The shared model carries the FIT constants as literals; they must be the numbers above. */
for (const key of Object.keys(FIT) as (keyof typeof FIT)[]) {
  if (RadarModel.FIT[key] !== FIT[key]) throw new Error(`dashboard/model.js and lib/fit.ts disagree on FIT.${key}`);
}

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

/** The model's stated constants. The fitted model's constants live in lib/fit.ts (FIT). */
export const MODEL = {
  version: 'launch-radar-5',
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

/* The screen itself lives in dashboard/model.js (see lib/shared.ts); these wrappers keep the
   names the rest of the program uses. The snapshot carries no parentProtocol field, so a
   below-floor product whose parent is invisible here can survive this screen; the method
   view says so rather than hiding it. */

/** Records no token: no market cap, no CoinGecko id, no ticker. */
export function recordsNoToken(p: Protocol): boolean {
  return RadarModel.recordsNoToken(p);
}

/** A wrapped, staked or bridged product of a traded token, or an exchange's own product. */
export function isProductOfTraded(p: Protocol): boolean {
  return RadarModel.isProductOfTraded(p);
}

/** The board's population: the watchlist's own rule with the size floor removed. */
export function isCleanPreToken(p: Protocol): boolean {
  return RadarModel.isCleanPreToken(p);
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

/** Score one protocol with the fitted model, through the shared dashboard/model.js. */
export function fittedValue(p: Protocol, asOf: string, result: FitResult): ValueBreakdown {
  return RadarModel.scoreRow(result.fit, { q1: result.residualQ1, q3: result.residualQ3 }, p, asOf);
}

/** The maturity multiplier at a given age in days; five years of no-token running saturates it. */
export function maturityForAge(age: number): number {
  return MODEL.maturity_base + (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_span;
}

/** The launch-radar-3 breakdown, kept only so the validation table can score the old formula. */
export interface LegacyBreakdown {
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

/** The previous model (launch-radar-3), kept as the validation table's comparison row. */
export function impliedValue(
  p: Protocol,
  asOf: string,
  rates: Map<string, CategoryRate>,
  globalMedian: number,
  unknownMaturity: number,
): LegacyBreakdown {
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
  implied_p25_usd: number;
  implied_p75_usd: number;
  model: ValueBreakdown;
  farm_steps: string[];
  farm: Omit<FarmPlan, 'steps'>;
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
  listed_at: string | null;
  symbol: string | null;
}

/** One comp of the fitted model, as the page needs it to re-run the fit in the browser. */
export interface CompRow {
  slug: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  listed_at: string | null;
}

/** The whole snapshot, accounted for: every protocol in exactly one lane. */
export interface Accounting {
  population: number;
  ranked: number;
  screened_out: number;
  mcap_recorded: number;
  mcap_nonpositive: number;
  token_no_cap: number;
}

/** One category's fitted level, for the dashboard's method view. */
export interface FitCategory {
  category: string;
  comps: number;
  median_residual_ln: number;
  level_ln: number;
}

/** Everything the dashboard renders, written to data.js by main.ts. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  constants: typeof FIT;
  farm_constants: typeof RadarModel.FARM;
  watchlist_size: number;
  board_size: number;
  population_size: number;
  live_size: number;
  comp_count: number;
  dated_comp_count: number;
  global_median_ratio: number;
  accounting: Accounting;
  fit: {
    size_intercept: number;
    size_slope: number;
    adopted_terms: string[];
    adopted: FitResult['adopted'];
    residual_q1_ln: number;
    residual_q3_ln: number;
    categories: FitCategory[];
  };
  validation: FitResult['validation'];
  gas_tiers: { label: string; usd: number; chains: string[] }[];
  comps: CompRow[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** Build the board and the dashboard's data from one snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const result = validateAndFit(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Protocol>();
  for (const p of snapshot.protocols) if (isCleanPreToken(p)) chosen.set(p.slug, p);
  // The watchlist is the floor: its slugs are on the board even if the screen above would pass one by.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const watch = new Set(snapshot.watchlist);
  const scored = [...chosen.values()].map((p) => ({ p, v: fittedValue(p, snapshot.as_of, result) }));
  scored.sort((a, b) => b.v.implied_value_usd - a.v.implied_value_usd || b.p.tvl_usd - a.p.tvl_usd || bySlugAsc(a.p, b.p));
  const board: BoardRow[] = scored.map((s, i) => {
    const plan = RadarModel.farmPlan(s.p, s.v.age_days, s.v.implied_value_usd, { onWatchlist: watch.has(s.p.slug), floorUsd: snapshot.floor_usd });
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
      implied_p25_usd: s.v.implied_p25_usd,
      implied_p75_usd: s.v.implied_p75_usd,
      model: s.v,
      farm_steps: plan.steps,
      farm: {
        ticket_usd: plan.ticket_usd,
        weeks: plan.weeks,
        visits: plan.visits,
        interval_days: plan.interval_days,
        chain: plan.chain,
        gas_usd: plan.gas_usd,
        total_gas_usd: plan.total_gas_usd,
        capital_cost_usd: plan.capital_cost_usd,
        total_cost_usd: plan.total_cost_usd,
        expected_take_usd: plan.expected_take_usd,
        breakeven_pct: plan.breakeven_pct,
        verdict: plan.verdict,
        adjusted: plan.adjusted,
      },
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
      listed_at: p.listed_at,
      symbol: p.symbol,
    }));
  const fitCategories: FitCategory[] = Object.entries(result.fit.categoryLevels)
    .map(([category, v]) => ({ category, comps: v.comps, median_residual_ln: round4(v.medianResidual), level_ln: round4(v.level) }))
    .sort((a, b) => b.comps - a.comps || (a.category < b.category ? -1 : 1));
  /* Every protocol of the snapshot in exactly one lane, counted from the snapshot itself:
     ranked on the board; records no token but screened out by the house rules; a market cap
     recorded (of which some are zero or less, and never enter the comps); or a token recorded
     with no market cap beside it. */
  const boardSlugs = new Set(board.map((r) => r.slug));
  const accounting: Accounting = {
    population: snapshot.protocols.length,
    ranked: board.length,
    screened_out: snapshot.protocols.filter((p) => recordsNoToken(p) && !boardSlugs.has(p.slug)).length,
    mcap_recorded: snapshot.protocols.filter((p) => p.mcap_usd !== null).length,
    mcap_nonpositive: snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd <= 0).length,
    token_no_cap: snapshot.protocols.filter((p) => p.mcap_usd === null && !recordsNoToken(p)).length,
  };
  const comps: CompRow[] = RadarModel.fitComps(snapshot.protocols).map((p) => ({
    slug: p.slug,
    category: p.category,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd!,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
  }));
  const adoptedTerms = ['ln TVL'];
  if (result.adopted.category) adoptedTerms.push('category level');
  if (result.adopted.growth) adoptedTerms.push('seven-day growth');
  if (result.adopted.age) adoptedTerms.push('age since listing');
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL.version,
    constants: FIT,
    farm_constants: RadarModel.FARM,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    population_size: snapshot.protocols.length,
    live_size: live.length,
    comp_count: result.comps,
    dated_comp_count: result.datedComps,
    global_median_ratio: result.medianRatio,
    accounting,
    fit: {
      size_intercept: round4(result.fit.sizeIntercept),
      size_slope: round4(result.fit.sizeSlope),
      adopted_terms: adoptedTerms,
      adopted: result.adopted,
      residual_q1_ln: result.residualQ1,
      residual_q3_ln: result.residualQ3,
      categories: fitCategories,
    },
    validation: result.validation,
    gas_tiers: [...RadarModel.GAS_TIERS.map((t) => ({ label: t.label, usd: t.usd, chains: t.chains })), { label: RadarModel.GAS_DEFAULT.label, usd: RadarModel.GAS_DEFAULT.usd, chains: ['every other chain'] }],
    comps,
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
