// The shared model, loaded from dashboard/model.js.
//
// The dashboard's model.js is the entry's one scoring implementation: the page loads it as a
// plain script, and this module evaluates the same bytes for the program. The validation
// ladder in lib/fit.ts and the board builder in lib/model.ts both score through it, so the
// numbers the page recomputes in a browser are the numbers the program wrote.

import { readFileSync } from 'node:fs';

/** A protocol, as the shared model reads it: the snapshot's ten fields. */
export interface SharedProtocol {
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

/** Which optional terms a candidate model carries, beyond the size line it always has. */
export interface TermSet {
  category: boolean;
  growth: boolean;
  age: boolean;
  noiseSeed: number | null;
}

/** One category's fitted level: its comp count, its median size-residual, the shrunk level. */
export interface CategoryLevel {
  comps: number;
  medianResidual: number;
  level: number;
}

/** A model fitted on a set of comps: everything its prediction needs, nothing else. */
export interface FittedModel {
  constantOnly: boolean;
  terms: TermSet;
  constantMedian: number;
  sizeIntercept: number;
  sizeSlope: number;
  categoryLevels: Record<string, CategoryLevel>;
  growthCoef: number;
  ageCoef: number;
  medianAgeShare: number;
  noiseCoef: number;
}

/** The full arithmetic of one protocol's implied value under the fitted model. */
export interface ValueBreakdown {
  category: string;
  category_comps: number;
  category_level_ln: number;
  size_line_ln: number;
  size_slope: number;
  log_ratio: number;
  predicted_ratio: number;
  implied_value_usd: number;
  implied_p25_usd: number;
  implied_p75_usd: number;
  age_days: number | null;
}

/** One protocol's farm plan: the steps, plus the figures the board summarises. */
export interface FarmPlan {
  steps: string[];
  ticket_usd: number;
  weeks: number;
  visits: number;
  interval_days: number;
  chain: string;
  gas_usd: number;
  total_gas_usd: number;
  capital_cost_usd: number;
  total_cost_usd: number;
  expected_take_usd: number;
  breakeven_pct: number;
  verdict: 'farm' | 'skip';
  adjusted: string | null;
}

/** The shared model's surface, as dashboard/model.js publishes it on globalThis. */
export interface RadarModelApi {
  FIT: {
    category_min_comps: number;
    category_shrinkage_k: number;
    growth_clamp_low: number;
    growth_clamp_high: number;
    age_cap_days: number;
    null_variants: number;
    null_bar_quantile: number;
  };
  FARM: { opportunity_rate: number; adjust_above_pct: number; farm_max_pct: number };
  GAS_TIERS: { chains: string[]; usd: number; label: string }[];
  GAS_DEFAULT: { usd: number; label: string };
  ageDays: (asOf: string, listedAt: string | null) => number | null;
  recordsNoToken: (p: SharedProtocol) => boolean;
  isProductOfTraded: (p: SharedProtocol) => boolean;
  isCleanPreToken: (p: SharedProtocol) => boolean;
  fitComps: (protocols: SharedProtocol[]) => SharedProtocol[];
  fitCandidate: (rows: SharedProtocol[], asOf: string, terms: TermSet) => FittedModel;
  predictLn: (fit: FittedModel, p: SharedProtocol, asOf: string) => number;
  looBand: (rows: SharedProtocol[], asOf: string, terms: TermSet) => { q1: number; q3: number };
  scoreRow: (fit: FittedModel, band: { q1: number; q3: number }, p: SharedProtocol, asOf: string) => ValueBreakdown;
  gasFor: (chain: string | undefined) => { usd: number; label: string };
  capitalFor: (tvl: number) => number;
  weeksFor: (age: number | null) => number;
  noiseValue: (p: SharedProtocol, seed: number) => number;
  olsOrigin: (xs: number[], ys: number[]) => number;
  farmPlan: (p: SharedProtocol, age: number | null, implied: number, opts: { onWatchlist: boolean; floorUsd: number }) => FarmPlan;
}

const source = readFileSync(new URL('../dashboard/model.js', import.meta.url), 'utf8');
(0, eval)(source);
const api = (globalThis as { RadarModel?: RadarModelApi }).RadarModel;
if (api === undefined) throw new Error('dashboard/model.js did not publish RadarModel');

export const RadarModel: RadarModelApi = api;
