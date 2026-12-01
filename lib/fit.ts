// Token Launch Radar — the fitted value model and its validation.
//
// The previous model (launch-radar-3) priced a protocol as TVL x a category multiple x a
// growth multiplier x a maturity multiplier, with the constants set by hand. An outside audit
// (Fable, 2026-12-01) fitted that formula to the launched protocols of this same snapshot and
// found it loses to giving every protocol the same multiple. This module replaces it with a
// model whose terms are chosen by measurement on the snapshot's own launched protocols:
//
//   target:  y = ln(market cap / TVL), fitted on the comps — launched protocols with a recorded
//            positive market cap, TVL > 0, centralised exchanges set aside (119 rows here).
//   terms:   added one at a time, in a fixed order — a size line (intercept + slope x ln TVL),
//            a category level (the median size-residual of the protocol's category, shrunk
//            toward 0 by the comp count, categories with fewer than 3 comps get none), a
//            seven-day growth slope, an age slope, and a meaningless term (a number hashed
//            from the slug) that exists to be rejected in public.
//   rule:    a term stays only if it clears two tests. Under leave-one-out — the validation
//            that scores every comp, so the one whose numbers can carry a significance test —
//            its typical-miss gain must beat the bar the meaningless terms set at that step:
//            the 90th percentile of the gains of 48 deterministic hash variants of the
//            meaningless term, each refitted the same way. And under walk-forward its typical
//            miss must shrink at all. The walk-forward split (44 train / 43 test here) is too
//            small to carry a bar of its own — its meaningless terms gain up to +15% there —
//            so it serves as a direction check, and every term's numbers under both validations
//            are published either way. A gain the size of a meaningless term's gain is not
//            evidence: on this snapshot the meaningless term itself gains +2.6% leave-one-out
//            and +4.5% walk-forward, and is rejected by the bar, as it must be.
//   validations: leave-one-out over the comps, and walk-forward — fit on the older half of the
//            dated comps (by listed_at), score the newer half. The metric is the typical miss:
//            exp(median |ln predicted - ln actual|), with the Spearman rank correlation beside it.
//
// The old model is carried through the same validations as a comparison row, refitted per fold
// from its own comp definition (a recorded market cap, zero included). Everything is computed
// from slug-sorted rows with closed-form fits and no random source, so two runs agree byte for
// byte. The full table — kept terms, dropped terms, the bar at each step — ships in data.js.

import { ageDays, categoryRates, impliedValue, maturityForAge, type Protocol, type Snapshot } from './model.ts';
import { RadarModel, type FittedModel, type TermSet } from './shared.ts';

/** The fitted model's stated constants. dashboard/model.js carries the same numbers as
 * literals; lib/model.ts asserts the two agree before anything is scored. */
export const FIT = {
  category_min_comps: 3,
  category_shrinkage_k: 6,
  growth_clamp_low: -50,
  growth_clamp_high: 100,
  age_cap_days: 1825,
  null_variants: 48,
  null_bar_quantile: 0.9,
};

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 1e2) / 1e2;
const bySlugAsc = (a: Protocol, b: Protocol): number => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** The comp set of the fitted model: a recorded positive market cap, TVL above zero, no CEX. */
export function fitComps(snapshot: Snapshot): Protocol[] {
  return RadarModel.fitComps(snapshot.protocols);
}

/** The old model's comp set: a recorded market cap, zero included. Kept for the comparison row. */
function legacyComps(snapshot: Snapshot): Protocol[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort(bySlugAsc);
}

function median(sorted: number[]): number {
  const n = sorted.length;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/** A quantile by linear interpolation between closest ranks (the type-7 definition). */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const frac = pos - lo;
  return sorted[lo]! + frac * (sorted[Math.min(lo + 1, sorted.length - 1)]! - sorted[lo]!);
}

/** Spearman rank correlation with averaged ties; null when either side never varies. */
function spearman(xs: number[], ys: number[]): number | null {
  if (new Set(xs).size < 2 || new Set(ys).size < 2) return null;
  const ranks = (v: number[]): number[] => {
    const order = v.map((_, i) => i).sort((i, j) => v[i]! - v[j]!);
    const r = new Array<number>(v.length);
    let i = 0;
    while (i < order.length) {
      let j = i;
      while (j + 1 < order.length && v[order[j + 1]!] === v[order[i]!]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[order[k]!] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = xs.length;
  const mx = rx.reduce((s, v) => s + v, 0) / n;
  const my = ry.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) * (rx[i]! - mx);
    dy += (ry[i]! - my) * (ry[i]! - my);
  }
  return dx === 0 || dy === 0 ? null : num / Math.sqrt(dx * dy);
}

const lnRatio = (p: Protocol): number => Math.log(p.mcap_usd! / p.tvl_usd);

// ------------------------------------------------------------------ one fitted model

/* The fitting itself — fitCandidate, predictLn, the meaningless term — lives in
   dashboard/model.js, shared with the page, and reaches this module through lib/shared.ts
   as RadarModel. What stays here is the ladder that chooses among candidates. */

// ------------------------------------------------------------------ validation machinery

/** One validation's outcome: rows scored, the typical miss as a multiple, the rank correlation. */
export interface ValidationScore {
  n: number;
  typical_miss: number;
  spearman: number | null;
}

/** A predictor: fit on the fold's training rows, then predict the target's ln ratio. */
type Predictor = (train: Protocol[], target: Protocol) => number;

function score(errs: number[], preds: number[], actuals: number[]): ValidationScore {
  const abs = errs.map((e) => Math.abs(e)).sort((a, b) => a - b);
  const rho = spearman(preds, actuals);
  return { n: errs.length, typical_miss: round4(Math.exp(median(abs))), spearman: rho === null ? null : round4(rho) };
}

/** Leave-one-out over the evaluation rows; trainFor supplies each fold's training rows. */
function evalLoo(evalRows: Protocol[], trainFor: (target: Protocol) => Protocol[], predict: Predictor): ValidationScore {
  const errs: number[] = [];
  const preds: number[] = [];
  const actuals: number[] = [];
  for (const target of evalRows) {
    const pr = predict(trainFor(target), target);
    errs.push(pr - lnRatio(target));
    preds.push(pr);
    actuals.push(lnRatio(target));
  }
  return score(errs, preds, actuals);
}

/** The walk-forward split of a row set: the older half of its dated rows trains, the newer scores. */
function wfSplit(rows: Protocol[]): { train: Protocol[]; test: Protocol[] } {
  const dated = rows
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : bySlugAsc(a, b)));
  const half = Math.ceil(dated.length / 2);
  return { train: dated.slice(0, half), test: dated.slice(half) };
}

function evalWf(test: Protocol[], train: Protocol[], predict: Predictor): ValidationScore & { train_n: number } {
  const errs: number[] = [];
  const preds: number[] = [];
  const actuals: number[] = [];
  for (const p of test) {
    const pr = predict(train, p);
    errs.push(pr - lnRatio(p));
    preds.push(pr);
    actuals.push(lnRatio(p));
  }
  return { ...score(errs, preds, actuals), train_n: train.length };
}

const candidatePredictor =
  (asOf: string, terms: TermSet): Predictor =>
  (train, target) =>
    RadarModel.predictLn(RadarModel.fitCandidate(train, asOf, terms), target, asOf);

const constantPredictor: Predictor = (train) => median(train.map(lnRatio).sort((a, b) => a - b));

/** The constant model plus one meaningless term: the null candidate of the size step. */
const constantNoisePredictor =
  (seed: number): Predictor =>
  (train, target) => {
    const med = median(train.map(lnRatio).sort((a, b) => a - b));
    const coef = RadarModel.olsOrigin(
      train.map((p) => RadarModel.noiseValue(p, seed)),
      train.map((p) => lnRatio(p) - med),
    );
    return med + coef * RadarModel.noiseValue(target, seed);
  };

/**
 * The old model as a predictor. Its folds come from its own comp definition: leave-one-out
 * drops the target from the 133-row set; walk-forward trains on its own dated rows inside the
 * same window the fitted models use (listed no later than the fitted train half's last row).
 */
function legacyPredictor(snapshot: Snapshot, rows: Protocol[]): { loo: ValidationScore; walk_forward: ValidationScore & { train_n: number } } {
  const legacy = legacyComps(snapshot);
  const predictWith = (trainRows: Protocol[], target: Protocol): number => {
    const clone: Snapshot = { ...snapshot, protocols: trainRows };
    const { rates, globalMedian } = categoryRates(clone);
    const ages = trainRows
      .map((p) => ageDays(snapshot.as_of, p.listed_at))
      .filter((x): x is number => x !== null)
      .sort((a, b) => a - b);
    const unknownMaturity = ages.length > 0 ? maturityForAge(median(ages)) : maturityForAge(0);
    const v = impliedValue(target, snapshot.as_of, rates, globalMedian, unknownMaturity);
    return Math.log(v.implied_value_usd / target.tvl_usd);
  };
  const looScore = evalLoo(rows, (target) => legacy.filter((p) => p.slug !== target.slug), predictWith);
  const split = wfSplit(rows);
  const cutoff = split.train[split.train.length - 1]!;
  const legacyTrain = legacy.filter(
    (p) => p.listed_at !== null && (p.listed_at < cutoff.listed_at! || (p.listed_at === cutoff.listed_at && p.slug <= cutoff.slug)),
  );
  const wfScore = evalWf(split.test, legacyTrain, predictWith);
  return { loo: looScore, walk_forward: wfScore };
}

// ------------------------------------------------------------------ the ladder

/** One row of the shipped validation table. */
export interface ValidationRow {
  id: string;
  terms: string[];
  loo: ValidationScore;
  walk_forward: ValidationScore & { train_n: number };
  gain_pct: { loo: number; walk_forward: number } | null;
  /** The leave-one-out bar at this step: the 90th percentile of the meaningless terms' gains. */
  bar_pct: number | null;
  kept: boolean | null;
  note: string | null;
}

/** The fitted model, its validation table, and the residual band the board's rows carry. */
export interface FitResult {
  fit: FittedModel;
  adopted: TermSet;
  comps: number;
  datedComps: number;
  medianRatio: number;
  residualQ1: number;
  residualQ3: number;
  validation: {
    rule: string;
    rows: ValidationRow[];
    age_dated_check: { loo_gain_pct: number; walk_forward_gain_pct: number; n: number } | null;
  };
}

const gainPct = (base: number, cand: number): number => round2(((base - cand) / base) * 100);

/** Both validations of one candidate on the comp rows. */
function bothValidations(rows: Protocol[], asOf: string, terms: TermSet): { loo: ValidationScore; wf: ValidationScore & { train_n: number } } {
  const split = wfSplit(rows);
  return {
    loo: evalLoo(rows, (target) => rows.filter((p) => p.slug !== target.slug), candidatePredictor(asOf, terms)),
    wf: evalWf(split.test, split.train, candidatePredictor(asOf, terms)),
  };
}

/**
 * The bar at one ladder step: the 90th percentile of the meaningless terms' leave-one-out
 * gains. `withNoise` builds the null candidate of one variant — the adopted model plus that
 * variant's hash term, refitted the same way as any real term.
 */
function nullBar(rows: Protocol[], baseLoo: ValidationScore, withNoise: (seed: number) => Predictor): number {
  const gains: number[] = [];
  for (let seed = 0; seed < FIT.null_variants; seed++) {
    const l = evalLoo(rows, (target) => rows.filter((p) => p.slug !== target.slug), withNoise(seed));
    gains.push(((baseLoo.typical_miss - l.typical_miss) / baseLoo.typical_miss) * 100);
  }
  gains.sort((a, b) => a - b);
  return round2(quantile(gains, FIT.null_bar_quantile));
}

/** The human-readable term list of a term set, in ladder order. */
function termsList(t: TermSet): string[] {
  const list = ['ln TVL'];
  if (t.category) list.push('category level');
  if (t.growth) list.push('seven-day growth');
  if (t.age) list.push('age since listing');
  if (t.noiseSeed !== null) list.push('a meaningless number hashed from the slug');
  return list;
}

/**
 * Run the ladder on the snapshot's comps and fit the adopted model on all of them.
 * The rule is fixed here, before any term is scored: a term stays only if its leave-one-out
 * gain beats the meaningless-term bar at its step and its typical miss shrinks walk-forward.
 */
export function validateAndFit(snapshot: Snapshot): FitResult {
  const asOf = snapshot.as_of;
  const rows = fitComps(snapshot);
  const dated = rows.filter((p) => p.listed_at !== null);
  const split = wfSplit(rows);
  const out: ValidationRow[] = [];

  // The old model, carried as a comparison row on the same scored rows.
  const legacy = legacyPredictor(snapshot, rows);
  out.push({
    id: 'previous-model',
    terms: ['category multiple (hand-set constants)', 'growth multiplier', 'maturity multiplier'],
    loo: legacy.loo,
    walk_forward: legacy.walk_forward,
    gain_pct: null,
    bar_pct: null,
    kept: null,
    note: 'the launch-radar-3 formula, refitted per fold from its own comp set (a recorded market cap, zero included, 133 rows); scored on the same rows as every other row of this table',
  });

  // The constant model is the ladder's floor.
  const constLoo = evalLoo(rows, (target) => rows.filter((p) => p.slug !== target.slug), constantPredictor);
  const constWf = evalWf(split.test, split.train, constantPredictor);
  out.push({
    id: 'constant',
    terms: [],
    loo: constLoo,
    walk_forward: constWf,
    gain_pct: null,
    bar_pct: null,
    kept: true,
    note: 'every protocol takes the comps’ median market-cap/TVL ratio',
  });

  // The size line is the ladder's base, judged against the same bar as every later term:
  // at this step the meaningless terms are added to the constant model.
  const emptyTerms: TermSet = { category: false, growth: false, age: false, noiseSeed: null };
  const sizeVals = bothValidations(rows, asOf, emptyTerms);
  const sizeBar = nullBar(rows, constLoo, (seed) => constantNoisePredictor(seed));
  const sizeGains = { loo: gainPct(constLoo.typical_miss, sizeVals.loo.typical_miss), walk_forward: gainPct(constWf.typical_miss, sizeVals.wf.typical_miss) };
  const sizeKept = sizeGains.loo > sizeBar && sizeGains.walk_forward > 0;
  out.push({
    id: 'size',
    terms: ['ln TVL'],
    loo: sizeVals.loo,
    walk_forward: sizeVals.wf,
    gain_pct: sizeGains,
    bar_pct: sizeBar,
    kept: sizeKept,
    note: 'the constant model plus a size line in ln TVL, judged against the same meaningless-term bar as every later term',
  });

  let adopted: TermSet = emptyTerms;
  let adoptedId = 'size';
  let base = sizeVals;
  if (!sizeKept) {
    // Not expected on a real snapshot: fall back to the constant model and stop the ladder.
    const fit = RadarModel.fitCandidate(rows, asOf, adopted);
    return finishWithConstant(snapshot, rows, dated, out, fit);
  }

  const steps: { id: string; term: string; apply: (t: TermSet) => TermSet }[] = [
    { id: 'category', term: 'category level', apply: (t) => ({ ...t, category: true }) },
    { id: 'growth', term: 'seven-day growth', apply: (t) => ({ ...t, growth: true }) },
    { id: 'age', term: 'age since listing', apply: (t) => ({ ...t, age: true }) },
    { id: 'meaningless', term: 'a meaningless number hashed from the slug', apply: (t) => ({ ...t, noiseSeed: 0 }) },
  ];
  let ageDatedCheck: FitResult['validation']['age_dated_check'] = null;

  for (const step of steps) {
    const cand = step.apply(adopted);
    const vals = bothValidations(rows, asOf, cand);
    const bar = nullBar(rows, base.loo, (seed) => candidatePredictor(asOf, { ...adopted, noiseSeed: seed }));
    const gains = { loo: gainPct(base.loo.typical_miss, vals.loo.typical_miss), walk_forward: gainPct(base.wf.typical_miss, vals.wf.typical_miss) };
    const kept = gains.loo > bar && gains.walk_forward > 0;
    let note: string | null = null;
    if (step.id === 'age') {
      // Age can only be measured where a start date exists; report the dated subset beside the
      // full-set verdict. The decision uses the full set, like every other term.
      const dSplit = wfSplit(dated);
      const baseDLoo = evalLoo(dated, (target) => dated.filter((p) => p.slug !== target.slug), candidatePredictor(asOf, adopted));
      const baseDWf = evalWf(dSplit.test, dSplit.train, candidatePredictor(asOf, adopted));
      const candDLoo = evalLoo(dated, (target) => dated.filter((p) => p.slug !== target.slug), candidatePredictor(asOf, cand));
      const candDWf = evalWf(dSplit.test, dSplit.train, candidatePredictor(asOf, cand));
      ageDatedCheck = {
        loo_gain_pct: gainPct(baseDLoo.typical_miss, candDLoo.typical_miss),
        walk_forward_gain_pct: gainPct(baseDWf.typical_miss, candDWf.typical_miss),
        n: dated.length,
      };
      note = `age is fitted on the ${dated.length} comps with a recorded start date and applied to the rest at the comps’ median age; on the dated subset alone its gains are ${ageDatedCheck.loo_gain_pct}% (leave-one-out) and ${ageDatedCheck.walk_forward_gain_pct}% (walk-forward)`;
    }
    if (step.id === 'meaningless') {
      note = 'the control term: a number hashed from the slug, carrying no information about the protocol. It is in the table so the bar every real term had to clear is itself on the record';
    }
    out.push({ id: `${adoptedId}+${step.id}`, terms: [...termsList(adopted), step.term], loo: vals.loo, walk_forward: vals.wf, gain_pct: gains, bar_pct: bar, kept, note });
    if (kept) {
      adopted = cand;
      adoptedId = `${adoptedId}+${step.id}`;
      base = vals;
    }
  }

  const fit = RadarModel.fitCandidate(rows, asOf, adopted);
  // The adopted model's leave-one-out residuals set the band each board row carries.
  const residuals: number[] = [];
  for (const target of rows) {
    const train = rows.filter((p) => p.slug !== target.slug);
    residuals.push(lnRatio(target) - RadarModel.predictLn(RadarModel.fitCandidate(train, asOf, adopted), target, asOf));
  }
  residuals.sort((a, b) => a - b);
  return {
    fit,
    adopted,
    comps: rows.length,
    datedComps: dated.length,
    medianRatio: round4(Math.exp(fit.constantMedian)),
    residualQ1: round4(quantile(residuals, 0.25)),
    residualQ3: round4(quantile(residuals, 0.75)),
    validation: {
      rule: 'a term stays only if its leave-one-out typical-miss gain over the adopted model beats the 90th percentile of the gains of 48 meaningless hash terms refitted the same way at that step, and its typical miss also shrinks under walk-forward, whose single split is too small to carry a bar of its own',
      rows: out,
      age_dated_check: ageDatedCheck,
    },
  };
}

/** The constant-model fallback, used only if the size line itself fails the bar. */
function finishWithConstant(snapshot: Snapshot, rows: Protocol[], dated: Protocol[], out: ValidationRow[], rawFit: FittedModel): FitResult {
  const fit: FittedModel = { ...rawFit, constantOnly: true };
  const residuals = rows.map((p) => lnRatio(p) - fit.constantMedian).sort((a, b) => a - b);
  return {
    fit,
    adopted: fit.terms,
    comps: rows.length,
    datedComps: dated.length,
    medianRatio: round4(Math.exp(fit.constantMedian)),
    residualQ1: round4(quantile(residuals, 0.25)),
    residualQ3: round4(quantile(residuals, 0.75)),
    validation: {
      rule: 'a term stays only if its leave-one-out typical-miss gain over the adopted model beats the 90th percentile of the gains of 48 meaningless hash terms refitted the same way at that step, and its typical miss also shrinks under walk-forward, whose single split is too small to carry a bar of its own',
      rows: out,
      age_dated_check: null,
    },
  };
}
