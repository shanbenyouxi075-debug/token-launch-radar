/* Token Launch Radar — the model, shared. This one plain script is the entry's scoring model:
   main.ts loads it and scores the board with it; the dashboard page loads it too and re-runs it
   in the browser, checking its values against the board the program wrote. No second implementation.
   The value model is fitted, not asserted: on the snapshot's launched protocols (the comps — a
   recorded positive market cap, TVL > 0, CEX set aside) it fits
     ln(market cap / TVL) = size line (intercept + slope x ln TVL) + the terms validation kept.
   Terms were offered one at a time — a category level, a growth slope, an age slope, and a
   meaningless number hashed from the slug — and a term stayed only if it shrank the typical
   miss under leave-one-out past the bar the meaningless terms set, and also shrank it
   walk-forward. The ladder that chose the terms is in lib/fit.ts; the fitting lives here.
   The farm plan is here too: category actions matched on the whole category name, each with a
   transaction count; a gas table keyed by the snapshot's own chain names; and a verdict from
   the model's own numbers — total cost against the ticket's pro-rata share of implied value.
   No clock, no random source: ages count from the snapshot's as_of date. */
'use strict';

const RadarModel = (() => {
  /* Stated constants. lib/model.ts checks FIT against lib/fit.ts at build time. FARM: the
     year's return charged against an idle ticket; the break-even share above which a plan is
     adjusted (cheapest chain, then a slower rhythm); the share above which it is a skip. */
  const FIT = { category_min_comps: 3, category_shrinkage_k: 6, growth_clamp_low: -50, growth_clamp_high: 100, age_cap_days: 1825, null_variants: 48, null_bar_quantile: 0.9 };
  const FARM = { opportunity_rate: 0.04, adjust_above_pct: 25, farm_max_pct: 100 };

  const DAY_MS = 86400000;
  const round4 = (n) => Math.round(n * 1e4) / 1e4;
  const round2 = (n) => Math.round(n * 1e2) / 1e2;
  const bySlugAsc = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

  /** Whole days from listed_at to as_of, or null when no start date is recorded. */
  function ageDays(asOf, listedAt) {
    if (listedAt === null) return null;
    const a = Date.parse(`${asOf}T00:00:00Z`);
    const b = Date.parse(`${listedAt}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / DAY_MS));
  }

  // ---------------------------------------------------------- the screen

  const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
  const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
  const wholeWord = (name, word) => new RegExp(`\\b${word}\\b`, 'i').test(name);

  /** Records no token: no market cap, no CoinGecko id, no ticker. */
  function recordsNoToken(p) {
    return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
  }

  /** A wrapped, staked or bridged product of a traded token, or an exchange's own product. */
  function isProductOfTraded(p) {
    if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
    if (wholeWord(p.name, 'wrapped') || wholeWord(p.name, 'staked') || wholeWord(p.name, 'staking')) return true;
    return EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e));
  }

  /** The board's population: the watchlist's own rule with the size floor removed. */
  function isCleanPreToken(p) {
    return recordsNoToken(p) && !VERSIONED.test(p.name) && !isProductOfTraded(p);
  }

  // ---------------------------------------------------------- fitting

  function median(sorted) {
    const n = sorted.length;
    return n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  }

  /** A quantile by linear interpolation between closest ranks (the type-7 definition). */
  function quantile(sorted, q) {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    const pos = q * (sorted.length - 1);
    const lo = Math.floor(pos);
    const frac = pos - lo;
    return sorted[lo] + frac * (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]);
  }

  /** Least squares y = a + b x, closed form. */
  function ols(xs, ys) {
    const n = xs.length;
    const mx = xs.reduce((s, v) => s + v, 0) / n;
    const my = ys.reduce((s, v) => s + v, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) * (xs[i] - mx);
    }
    const b = den === 0 ? 0 : num / den;
    return { a: my - b * mx, b };
  }

  /** Least squares through the origin: the slope of one added term on the residuals before it. */
  function olsOrigin(xs, ys) {
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += xs[i] * ys[i];
      den += xs[i] * xs[i];
    }
    return den === 0 ? 0 : num / den;
  }

  /** FNV-1a over a text: a deterministic number in [0, 1) that means nothing. */
  function hashUnit(text, seed) {
    let h = seed === 0 ? 2166136261 : (2166136261 ^ Math.imul(seed, 2654435761)) | 0;
    const s = seed === 0 ? text : `${text}#${seed}`;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967296;
  }

  const noiseValue = (p, seed) => hashUnit(p.slug, seed);
  const lnRatio = (p) => Math.log(p.mcap_usd / p.tvl_usd);
  const clampGrowth = (p) => Math.min(FIT.growth_clamp_high, Math.max(FIT.growth_clamp_low, p.change_7d ?? 0));
  const ageShare = (age) => Math.min(age, FIT.age_cap_days) / FIT.age_cap_days;

  /** The comp set: a recorded positive market cap, TVL above zero, no CEX. */
  function fitComps(protocols) {
    return protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX').sort(bySlugAsc);
  }

  /** Fit one candidate on the given comps. Terms fit in order, each on the residuals before it. */
  function fitCandidate(rows, asOf, terms) {
    const ys = rows.map(lnRatio);
    const constantMedian = median([...ys].sort((a, b) => a - b));
    const { a, b } = ols(rows.map((p) => Math.log(p.tvl_usd)), ys);
    const sizePred = (p) => a + b * Math.log(p.tvl_usd);
    const categoryLevels = {};
    if (terms.category) {
      const groups = new Map();
      for (const p of rows) {
        const key = p.category ?? 'Uncategorised';
        const arr = groups.get(key);
        const residual = lnRatio(p) - sizePred(p);
        if (arr === undefined) groups.set(key, [residual]);
        else arr.push(residual);
      }
      for (const [category, residuals] of groups) {
        const med = median([...residuals].sort((x, y) => x - y));
        const level = residuals.length >= FIT.category_min_comps ? (residuals.length * med) / (residuals.length + FIT.category_shrinkage_k) : 0;
        categoryLevels[category] = { comps: residuals.length, medianResidual: med, level };
      }
    }
    const levelOf = (p) => categoryLevels[p.category ?? 'Uncategorised']?.level ?? 0;
    const midPred = (p) => sizePred(p) + levelOf(p);
    let growthCoef = 0;
    if (terms.growth) growthCoef = olsOrigin(rows.map(clampGrowth), rows.map((p) => lnRatio(p) - midPred(p)));
    const grownPred = (p) => midPred(p) + growthCoef * clampGrowth(p);
    let ageCoef = 0;
    let medianAgeShare = 0;
    if (terms.age) {
      const dated = rows.filter((p) => ageDays(asOf, p.listed_at) !== null);
      const ages = dated.map((p) => ageDays(asOf, p.listed_at)).sort((x, y) => x - y);
      medianAgeShare = ages.length > 0 ? ageShare(median(ages)) : 0;
      if (dated.length > 0) ageCoef = olsOrigin(dated.map((p) => ageShare(ageDays(asOf, p.listed_at))), dated.map((p) => lnRatio(p) - grownPred(p)));
    }
    const agedPred = (p) => {
      const age = ageDays(asOf, p.listed_at);
      return grownPred(p) + ageCoef * (age === null ? medianAgeShare : ageShare(age));
    };
    let noiseCoef = 0;
    if (terms.noiseSeed !== null) {
      const seed = terms.noiseSeed;
      noiseCoef = olsOrigin(rows.map((p) => noiseValue(p, seed)), rows.map((p) => lnRatio(p) - agedPred(p)));
    }
    return { constantOnly: false, terms, constantMedian, sizeIntercept: a, sizeSlope: b, categoryLevels, growthCoef, ageCoef, medianAgeShare, noiseCoef };
  }

  /** One protocol's predicted ln(market cap / TVL) under a fitted model. */
  function predictLn(fit, p, asOf) {
    if (fit.constantOnly) return fit.constantMedian;
    let v = fit.sizeIntercept + fit.sizeSlope * Math.log(p.tvl_usd);
    if (fit.terms.category) v += fit.categoryLevels[p.category ?? 'Uncategorised']?.level ?? 0;
    if (fit.terms.growth) v += fit.growthCoef * clampGrowth(p);
    if (fit.terms.age) {
      const age = ageDays(asOf, p.listed_at);
      v += fit.ageCoef * (age === null ? fit.medianAgeShare : ageShare(age));
    }
    if (fit.terms.noiseSeed !== null) v += fit.noiseCoef * noiseValue(p, fit.terms.noiseSeed);
    return v;
  }

  /** The adopted model's leave-one-out residual quartiles: the band every board row carries. */
  function looBand(rows, asOf, terms) {
    const residuals = [];
    for (const target of rows) {
      const train = rows.filter((p) => p.slug !== target.slug);
      residuals.push(lnRatio(target) - predictLn(fitCandidate(train, asOf, terms), target, asOf));
    }
    residuals.sort((a, b) => a - b);
    return { q1: round4(quantile(residuals, 0.25)), q3: round4(quantile(residuals, 0.75)) };
  }

  /** Score one protocol: the full arithmetic of its implied value, so a row shows its work. */
  function scoreRow(fit, band, p, asOf) {
    const level = fit.categoryLevels[p.category ?? 'Uncategorised'];
    const ln = predictLn(fit, p, asOf);
    const ratio = Math.exp(ln);
    const implied = Math.max(1, Math.round(p.tvl_usd * ratio));
    return {
      category: p.category ?? 'Uncategorised',
      category_comps: level?.comps ?? 0,
      category_level_ln: round4(level?.level ?? 0),
      size_line_ln: round4(fit.sizeIntercept + fit.sizeSlope * Math.log(p.tvl_usd)),
      size_slope: round4(fit.sizeSlope),
      log_ratio: round4(ln),
      predicted_ratio: round4(ratio),
      implied_value_usd: implied,
      implied_p25_usd: Math.max(1, Math.round(p.tvl_usd * Math.exp(ln + band.q1))),
      implied_p75_usd: Math.max(1, Math.round(p.tvl_usd * Math.exp(ln + band.q3))),
      age_days: ageDays(asOf, p.listed_at),
    };
  }

  // ---------------------------------------------------------- farm plans

  /** Gas money for one on-chain transaction, by chain — the snapshot's own chain names. */
  const GAS_TIERS = [
    { chains: ['Ethereum'], usd: 9, label: 'high-fee mainnet' },
    { chains: ['Solana'], usd: 0.05, label: 'near-zero fees' },
    { chains: ['Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Mode', 'Taiko', 'Metis', 'Unichain', 'Ink', 'World Chain', 'Fraxtal', 'Sophon', 'Swellchain', 'Manta', 'Starknet', 'Polygon zkEVM', 'X Layer', 'Op_Bnb', 'Morph', 'Zircuit', 'RISE', 'MegaETH', 'Katana', 'Soneium'], usd: 0.25, label: 'low-fee L2' },
    { chains: ['Binance', 'Polygon', 'Avalanche', 'Fantom', 'Sonic', 'Tron', 'Celo', 'Moonbeam', 'Cronos', 'Near', 'Aptos', 'Sui', 'Hyperliquid L1', 'Monad', 'Berachain', 'Sei', 'Plasma', 'Kava', 'Evmos', 'CORE', 'Algorand', 'Flare', 'RSK', 'BSquared', 'Ronin', 'Klaytn', 'Plume Mainnet', 'Stellar', 'Bitlayer', 'Mezo'], usd: 0.35, label: 'low-fee chain' },
  ];
  const GAS_DEFAULT = { usd: 1.5, label: 'mid-fee chain' };

  /** The gas tier of one chain. */
  function gasFor(chain) {
    if (chain === undefined) return GAS_DEFAULT;
    for (const tier of GAS_TIERS) if (tier.chains.includes(chain)) return { usd: tier.usd, label: tier.label };
    return GAS_DEFAULT;
  }

  /** Position capital by TVL band: a meaningful but survivable ticket at each size. */
  function capitalFor(tvl) {
    if (tvl >= 1000000000) return 500;
    if (tvl >= 250000000) return 250;
    if (tvl >= 50000000) return 150;
    if (tvl >= 10000000) return 100;
    return 50;
  }

  /** Weeks of visible history a plan builds, by the protocol's age: younger boards ask for more. */
  function weeksFor(age) {
    if (age === null) return 8;
    if (age < 180) return 10;
    if (age < 365) return 8;
    return 6;
  }

  /** Money with its meaningful digits kept: cents below $100, whole dollars above. */
  const money = (n) => {
    if (n < 100) {
      const s = n.toFixed(2);
      return `$${s.endsWith('.00') ? s.slice(0, -3) : s}`;
    }
    return `$${Math.round(n).toLocaleString('en-US')}`;
  };
  const wholeUsd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

  /* The two working actions of a plan, as [core text, core transactions, second text, second
     transactions], matched on the whole category name — never on a substring, so 'Chain' cannot
     fall into an 'AI' branch and 'Indexes' cannot fall into a 'DEX' one. Counts: an approve plus
     the action is 2, a move is a withdrawal plus a deposit, a call on a set allowance is 1. */
  const ACTIONS = {
    'Risk Curators': ['Allocate the ticket into one of its curated vaults', 2, 'Move a small part of the position into a second vault it curates', 2],
    'Onchain Capital Allocator': ['Deposit the ticket into one of its on-chain allocation vaults', 2, 'Shift a small part of the position into a second strategy it runs', 2],
    'Collateral Markets': ['Supply collateral and open one small position in its market', 2, 'Adjust the position once — add or trim collateral — on a later day', 1],
    Dexs: ['Add liquidity to its highest-volume trading pair', 2, 'Make one small swap in each direction through the same pool', 2],
    Lending: ['Supply USDC in its main lending market', 2, 'Borrow a small amount against the position, hold it a day, and repay it in full', 2],
    'Uncollateralized Lending': ['Supply USDC to its uncollateralized lending pool — its loans rest on the borrower’s record, not on collateral posted here', 2, 'Supply a second, smaller tranche on a later day, on the allowance the first supply set', 1],
    CDP: ['Deposit collateral and mint its stablecoin against the position', 2, 'Repay a small part of the minted debt, then mint it again on a later day', 2],
    'CDP Manager': ['Open a collateralised position through its manager and mint its stablecoin', 2, 'Top up the position’s collateral once, so the record shows active management', 1],
    'Stablecoin Wrapper': ['Wrap part of the ticket’s stablecoin into its wrapped form', 2, 'Unwrap a small part back, then wrap it again on a later day', 2],
    'Dual-Token Stablecoin': ['Deposit the collateral asset and mint its stablecoin', 2, 'Stake the minted stablecoin in its savings module', 2],
    Yield: ['Deposit the ticket into its main yield vault', 2, 'Claim the accrued rewards once and redeposit them into the same vault', 2],
    'Yield Aggregator': ['Deposit the ticket into one of its auto-compounding vaults', 2, 'Move a small part of the position into a second vault it aggregates', 2],
    Farm: ['Deposit the ticket into its main farm and stake the position', 2, 'Harvest the rewards once and restake them', 2],
    'Leveraged Farming': ['Open one small leveraged position in its main farm, at the lowest leverage it offers', 2, 'Harvest once and use the rewards to top up the position', 2],
    'Basis Trading': ['Deposit the ticket into its basis-trading vault, which holds the hedged position for you', 2, 'Top up the position once on a later day, on the allowance the first deposit set', 1],
    'Liquidity Manager': ['Deposit the ticket into one of its managed liquidity positions', 2, 'Move a small part into a second managed range it offers', 2],
    'Staking Pool': ['Stake the chain’s native asset in its pool and take the staking receipt', 2, 'Top up the stake once on a later day', 1],
    Restaking: ['Deposit the ticket into its restaking vault and take the restaked receipt', 2, 'Top up the restaked position once on a later day', 1],
    RWA: ['Mint or deposit into its real-world-asset product and take the receipt asset', 2, 'Make one small top-up deposit and hold the receipt asset in the same wallet', 1],
    'Anchor BTC': ['Deposit bitcoin-side collateral and mint its bitcoin-backed asset against it', 2, 'Top up the position once and hold the minted asset in the same wallet', 1],
    'Decentralized BTC': ['Deposit bitcoin-side collateral and mint its bitcoin-backed asset against it', 2, 'Top up the position once and hold the minted asset in the same wallet', 1],
    Derivatives: ['Deposit margin and open one small hedged position', 2, 'Adjust or roll the position once, so the account shows two-sided activity', 1],
    'Interest Rate Derivatives': ['Deposit margin and open one small interest-rate position', 2, 'Roll the position once — close it and reopen it on a later day', 2],
    'Prediction Market': ['Fund the account and take one small position in an active market', 2, 'Settle a finished market and take a position in the next one', 2],
    Chain: ['Bridge a small part of the ticket to the chain and make one transaction there — a swap in its main app', 2, 'Use one of the chain’s own apps — its main DEX or lending market — once', 1],
    'Cross Chain Bridge': ['Bridge a small part of the ticket across one of its routes', 1, 'Bridge a second, smaller amount back on a later day', 1],
    CeDeFi: ['Deposit the ticket into its main earn product', 2, 'Move a small part into a second earn product it offers', 2],
    Insurance: ['Buy a small cover policy on a position you actually hold', 1, 'Renew or extend the cover once before it lapses', 1],
    Payments: ['Activate the account and route one real payment through it', 1, 'Make one payment a week, so the usage history is continuous', 1],
    'Crypto Card Issuer': ['Activate the card and make one real purchase with it', 1, 'Make one purchase a week, so the spending history is continuous', 1],
    'OTC Marketplace': ['Complete one small trade through its marketplace', 1, 'Complete a second trade on a different day', 1],
    'Governance Incentives': ['Deposit the ticket into the product its incentives point at and register for the incentive programme', 2, 'Claim the incentive once, when it lands', 1],
    Indexes: ['Mint a small position in its main index product', 2, 'Rebalance or top up the index position once', 1],
  };
  const ACTIONS_DEFAULT = ['Deposit the ticket into its main product and switch on its core feature', 2, 'Make one more core interaction — a deposit, a vote or a claim — on a later day', 1];

  /** Keep a step inside the gate's 20..600 characters without cutting a word in half where avoidable. */
  function fitStep(s) {
    if (s.length <= 600) return s;
    const cut = s.slice(0, 596);
    const at = cut.lastIndexOf(' ');
    return `${at > 400 ? cut.slice(0, at) : cut}...`;
  }

  const growthBand = (change) => (change === null ? 'unreported' : change > 2 ? 'rising' : change < -2 ? 'falling' : 'flat');
  const ageBand = (age) => (age === null ? 'unknown' : age < 180 ? 'young' : age < 730 ? 'established' : 'veteran');
  const signedPct = (n) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
  const absPct = (n) => `${Math.abs(n).toFixed(1)}%`;
  const pctText = (n) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));
  const dilutionText = (sharePct) => (sharePct < 0.001 ? `${sharePct.toPrecision(2)}%` : `${sharePct.toFixed(3)}%`);

  /**
   * One protocol's farm plan, costed against the model's own value for it. The ticket's
   * pro-rata take is implied x ticket / TVL — what it would receive if the launch were worth
   * the model's value and the whole of it reached depositors in proportion to TVL — and
   * break-even is the share of that value that must reach depositors for the plan's total cost
   * (gas at counted transactions, plus the idle-capital charge) to pay for itself. A plan past
   * FARM.adjust_above_pct moves first to the cheapest chain in the protocol's own list, then to
   * a slower rhythm; one still past FARM.farm_max_pct is a skip. opts: { onWatchlist, floorUsd }
   * — a protocol at or above the floor that the house screen left off its watchlist gets no
   * launch-count wording: the house may have seen a parent this snapshot does not carry.
   */
  function farmPlan(p, age, implied, opts) {
    const [core, coreTx, second, secondTx] = ACTIONS[p.category ?? ''] ?? ACTIONS_DEFAULT;
    const ticket = capitalFor(p.tvl_usd);
    const weeks = weeksFor(age);
    const days = weeks * 7;
    const firstChain = p.chains[0] ?? 'its main chain';
    let cheapest = firstChain;
    for (const c of p.chains) if (gasFor(c).usd < gasFor(cheapest).usd) cheapest = c;

    const costed = (chain, intervalDays) => {
      const perTx = gasFor(chain).usd;
      const visits = Math.max(1, Math.round(days / intervalDays));
      const tx = coreTx + secondTx + visits;
      const gas = Math.round(perTx * tx * 100) / 100;
      const capitalCost = Math.round(ticket * FARM.opportunity_rate * (days / 365) * 100) / 100;
      const total = Math.round((gas + capitalCost) * 100) / 100;
      const take = (implied * ticket) / p.tvl_usd;
      return { chain, perTx, intervalDays, visits, tx, gas, capitalCost, total, take, breakeven: (total / take) * 100 };
    };

    let plan = costed(firstChain, 7);
    let adjusted = null;
    if (plan.breakeven > FARM.adjust_above_pct && cheapest !== firstChain) {
      plan = costed(cheapest, 7);
      adjusted = 'chain';
    }
    if (plan.breakeven > FARM.adjust_above_pct) {
      plan = costed(plan.chain, 14);
      adjusted = adjusted === null ? 'frequency' : 'chain+frequency';
    }
    if (plan.breakeven > FARM.adjust_above_pct) {
      plan = costed(plan.chain, 30);
      adjusted = adjusted === null ? 'frequency' : 'chain+frequency';
    }
    const verdict = plan.breakeven <= FARM.farm_max_pct ? 'farm' : 'skip';
    const screened = !opts.onWatchlist && p.tvl_usd >= opts.floorUsd;
    const gasText = money(plan.perTx);
    const summary = {
      ticket_usd: ticket, weeks, visits: plan.visits, interval_days: plan.intervalDays, chain: plan.chain,
      gas_usd: plan.perTx, total_gas_usd: plan.gas, capital_cost_usd: plan.capitalCost, total_cost_usd: plan.total,
      expected_take_usd: Math.round(plan.take * 100) / 100, breakeven_pct: round2(plan.breakeven), verdict, adjusted,
    };

    if (verdict === 'skip') {
      const steps = [
        `Verdict for ${p.name}: skip. Even on its cheapest chain (${plan.chain}, ${gasText} a transaction) at a monthly rhythm, this plan costs about ${money(plan.total)} — ${money(plan.gas)} of gas over ${plan.tx} transactions plus ${money(plan.capitalCost)} of capital cost — against a pro-rata take of ${money(plan.take)} if the whole implied value of ${wholeUsd(implied)} reached depositors: break-even ${pctText(plan.breakeven)}%. Cost: $0 — nothing is deposited. Time: about 2 minutes to read.`,
        `Watch instead: check ${p.name}’s own app weekly for a points or rewards page, which would change this arithmetic — points pay for activity, not for a share of TVL. Cost: $0. Time: about 5 minutes of work a week.`,
        `Revisit this plan if its TVL grows past ${wholeUsd(p.tvl_usd * 1.5)} (50% above the snapshot’s ${wholeUsd(p.tvl_usd)}), if it adds a chain cheaper than ${plan.chain}, or if a points programme opens; until then the ticket earns more left undeployed. Cost: $0. Time: about 5 minutes to recheck.`,
      ];
      return { steps: steps.map(fitStep), ...summary };
    }

    const gBand = growthBand(p.change_7d);
    const aBand = ageBand(age);
    const years = age === null ? 0 : Math.floor(age / 365);
    const hands = 35 + 5 * plan.visits + 5 * weeks;
    const rhythm = plan.intervalDays === 7 ? 'every week' : plan.intervalDays === 14 ? 'every two weeks' : 'every month';
    const switchNote =
      adjusted !== null && adjusted.includes('chain')
        ? ` ${plan.chain} is the cheapest of its ${p.chains.length} chains at ${gasText} a transaction; on ${firstChain} the same plan’s gas would total ${money(costed(firstChain, plan.intervalDays).gas)}.`
        : '';
    const setupTail = screened
      ? ` The house screen left ${p.name} off its watchlist at this size, so keep this wallet dedicated to it alone and the position at ticket size — no more.`
      : aBand === 'young'
        ? ` ${p.name} has only ${age} days of recorded history, so early, ordinary wallets are the ones a launch can still count — make this wallet before anything else on ${plan.chain}.`
        : aBand === 'veteran'
          ? ` ${p.name} has run about ${years} years with no token; long-quiet boards reward wallets whose history is long and boring, so keep this wallet dedicated to it alone.`
          : aBand === 'unknown'
            ? ` No start date is recorded for ${p.name}, so start the clock now: from here on, this wallet’s own history is the record that counts.`
            : ` Use this wallet for ${p.name} and nothing speculative: a clean, single-purpose history is what a tally reads best.`;
    const weeklyTail =
      gBand === 'rising'
        ? ` TVL is climbing (${signedPct(p.change_7d)} in seven days); while it does, consistency reads better than size — keep the amount the same even if the board gets busy.`
        : gBand === 'falling'
          ? ` TVL is down ${absPct(p.change_7d)} in seven days; do not chase the dip with bigger deposits — a small, identical interaction is the point.`
          : gBand === 'flat'
            ? ` TVL is roughly flat this week (${signedPct(p.change_7d)}), which is when steady, identical visits stand out most against one-off visitors.`
            : ` No seven-day change is recorded, so there is no momentum to read — a small, identical interaction is the whole signal.`;
    const watchHead =
      aBand === 'veteran'
        ? `After about ${years} years with no token, an announcement can come with little warning: check ${p.name}’s own app and its official announcements weekly and save a screenshot of the balance;`
        : aBand === 'young'
          ? `Check ${p.name}’s own app weekly: young boards usually open a points or rewards page before any token is mentioned, and an early place in that record is the point of starting now. Save a screenshot of the balance each visit;`
          : aBand === 'unknown'
            ? `With no start date on record, the first signal to watch for is a points or rewards page appearing at all: check ${p.name}’s own app weekly and save a screenshot of the balance;`
            : `Check ${p.name}’s own app weekly for a points or rewards page and save a screenshot of the balance;`;

    const steps = [
      `Plan for ${p.name}: a ${wholeUsd(ticket)} ticket on ${plan.chain} for ${weeks} weeks. Total cost about ${money(plan.total)} — ${money(plan.gas)} of gas (${plan.tx} transactions at ${gasText}) plus ${money(plan.capitalCost)} of capital cost, the ticket standing idle ${days} days at 4% a year (a stated constant). At the model’s implied value of ${wholeUsd(implied)}, this ticket’s pro-rata take is ${money(plan.take)} and break-even is ${pctText(plan.breakeven)}%; the ticket is ${dilutionText((ticket / p.tvl_usd) * 100)} of its TVL. Verdict: farm. Cost: ${money(plan.total)} across the plan. Time: about ${hands} minutes of hands-on work over ${weeks} weeks.`,
      `Set up a fresh wallet for ${p.name}, fund it on ${plan.chain} with the ${wholeUsd(ticket)} ticket plus about ${money(plan.gas)} of gas money — the plan’s whole gas budget — and keep the seed phrase offline.${switchNote}${setupTail} Cost: the funding is moved, not spent. Time: about 10 minutes of work.`,
      `${core} with ${wholeUsd(ticket)}. Cost: ${coreTx} transactions, about ${money(plan.perTx * coreTx)} of gas on ${plan.chain} (${gasFor(plan.chain).label}). Time: about 15 minutes of work.`,
      `${second}. Cost: ${secondTx} transaction${secondTx === 1 ? '' : 's'}, about ${money(plan.perTx * secondTx)} of gas. Time: about 10 minutes of work.`,
      `Repeat one small interaction ${rhythm} — ${plan.visits} visits over ${weeks} weeks — so the wallet shows a history instead of a single visit.${weeklyTail} Cost: about ${gasText} of gas a visit, ${money(plan.perTx * plan.visits)} across the plan. Time: about 5 minutes of work a visit.`,
      `Keep the position open for at least ${days} days. Exit early if its TVL falls below ${wholeUsd(p.tvl_usd * 0.7)} — 30% under the snapshot’s ${wholeUsd(p.tvl_usd)} — or if the ${weeks} weeks pass with no points or rewards page and no launch announcement; both triggers are numbers, not feelings. Cost: $0 while holding. Time: no hands-on work; the position stays open at least ${days} days.`,
      `${watchHead} if a token or claim is announced, use only the link the protocol itself publishes, never a link from a comment or a message. Cost: $0. Time: about 5 minutes of work a week.`,
    ];
    return { steps: steps.map(fitStep), ...summary };
  }

  return { FIT, FARM, GAS_TIERS, GAS_DEFAULT, ageDays, recordsNoToken, isProductOfTraded, isCleanPreToken, fitComps, fitCandidate, predictLn, looBand, scoreRow, gasFor, capitalFor, weeksFor, farmPlan, noiseValue, olsOrigin };
})();

globalThis.RadarModel = RadarModel;
