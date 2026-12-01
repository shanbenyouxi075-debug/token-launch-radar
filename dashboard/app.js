/* Token Launch Radar — the page. Reads window.RADAR (written by main.ts from the same rows as
   board.json) and renders four views by hash route: #/ the board, #/p/<slug> one protocol,
   #/live the launched set, #/method the model. It also re-runs the model: model.js, loaded
   before this script, is the same file main.ts scored with, and the board reports the comparison.
   No framework, no fetch, no network. */
'use strict';

const R = window.RADAR;
const M = window.RadarModel;
const app = document.getElementById('app');
const bySlug = new Map(R.rows.map((r) => [r.slug, r]));

/* The nav carries the counts, so every view shows the split at a glance. */
const NAV_LABELS = { board: `Unissued (${R.board_size})`, live: `Issued (${R.live_size})`, method: 'Methodology' };
for (const a of document.querySelectorAll('[data-nav]')) {
  const label = NAV_LABELS[a.getAttribute('data-nav')];
  if (label !== undefined) a.textContent = label;
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function fmtUsd(n) {
  if (n === null || n === undefined) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}
const fmtFull = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmtPct = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const fmtAge = (d) => (d === null || d === undefined ? 'unknown' : d >= 730 ? `${(d / 365).toFixed(1)} yrs` : `${d} days`);
const fmtSig = (n) => String(Number(n.toPrecision(4)));
const fmtMult = (n) => `${fmtSig(n)}×`;
const pctCls = (n) => (n === null || n === undefined || n === 0 ? '' : n > 0 ? 'pos' : 'neg');
const aboveFloor = (r) => !r.on_watchlist && r.tvl_usd >= R.floor_usd;

/* ------------------------------------------------- the model, re-run on this page */

const check = (() => {
  try {
    const comps = M.fitComps(R.comps);
    const fit = M.fitCandidate(comps, R.as_of, R.fit.adopted);
    const band = M.looBand(comps, R.as_of, R.fit.adopted);
    let ok = 0;
    for (const r of R.rows) {
      const s = M.scoreRow(fit, band, r, R.as_of);
      if (s.implied_value_usd === r.implied_value_usd && s.implied_p25_usd === r.implied_p25_usd && s.implied_p75_usd === r.implied_p75_usd) ok++;
    }
    return { ok, total: R.rows.length, bandOk: band.q1 === R.fit.residual_q1_ln && band.q3 === R.fit.residual_q3_ln, fit, band };
  } catch (e) {
    return { error: String(e) };
  }
})();

const checkLine = () =>
  check.error !== undefined
    ? `<p class="checkline bad">This page tried to re-run the model (model.js) and failed: ${esc(check.error)}</p>`
    : `<p class="checkline ${check.ok === check.total && check.bandOk ? 'good' : 'bad'}">Checked on this page: model.js — the same file the program scored with — was re-run here on the ${R.comp_count} comps; ${check.ok} of ${check.total} implied values and bands it computes agree with the board the program wrote${check.bandOk ? ', residual band included' : ''}.</p>`;

/* ------------------------------------------------------------------ board */

const BANDS = [
  ['all', 'All sizes'],
  ['b1', 'TVL $1B and up'],
  ['b2', 'TVL $250M – $1B'],
  ['b3', 'TVL $50M – $250M'],
  ['b4', 'TVL $10M – $50M'],
  ['b5', 'TVL under $10M'],
];
const inBand = (tvl, band) =>
  band === 'all' ? true :
  band === 'b1' ? tvl >= 1e9 :
  band === 'b2' ? tvl >= 2.5e8 && tvl < 1e9 :
  band === 'b3' ? tvl >= 5e7 && tvl < 2.5e8 :
  band === 'b4' ? tvl >= 1e7 && tvl < 5e7 :
  tvl < 1e7;

const boardState = { q: '', cat: 'all', chain: 'all', band: 'all', wl: false, sort: 'rank', dir: 1 };

function boardRows() {
  const s = boardState;
  let rows = R.rows.filter(
    (r) =>
      (s.cat === 'all' || (r.category ?? 'Uncategorised') === s.cat) &&
      (s.chain === 'all' || r.chains.includes(s.chain)) &&
      inBand(r.tvl_usd, s.band) &&
      (!s.wl || r.on_watchlist) &&
      (s.q === '' || r.name.toLowerCase().includes(s.q) || r.slug.includes(s.q)),
  );
  const key = {
    rank: (r) => r.rank,
    name: (r) => r.name.toLowerCase(),
    tvl: (r) => r.tvl_usd,
    change: (r) => r.change_7d ?? -Infinity,
    age: (r) => r.age_days ?? -1,
    ratio: (r) => r.model.predicted_ratio,
    implied: (r) => r.implied_value_usd,
  }[s.sort];
  rows = rows.slice().sort((a, b) => {
    const x = key(a), y = key(b);
    return (x < y ? -1 : x > y ? 1 : a.slug < b.slug ? -1 : 1) * s.dir;
  });
  return rows;
}

function th(label, sortKey, cls) {
  const s = boardState;
  const arrow = s.sort === sortKey ? `<span class="dir">${s.dir === 1 ? '▲' : '▼'}</span>` : '';
  return `<th class="sortable ${cls || ''}" data-sort="${sortKey}">${label} ${arrow}</th>`;
}

function validationTable() {
  const rows = R.validation.rows;
  const label = (v) =>
    v.id === 'previous-model' ? 'Previous model (hand-set constants)' :
    v.id === 'constant' ? 'Constant — the comps’ median ratio for everyone' :
    v.terms.join(' + ');
  const miss = (n) => `×${n.toFixed(2)}`;
  const rho = (n) => (n === null ? '—' : n.toFixed(2));
  const gain = (v) => (v.gain_pct === null ? '—' : `${v.gain_pct.loo > 0 ? '+' : ''}${v.gain_pct.loo}% / ${v.gain_pct.walk_forward > 0 ? '+' : ''}${v.gain_pct.walk_forward}%`);
  const verdict = (v) => (v.kept === null ? '<span class="vd-cmp">comparison</span>' : v.kept ? '<span class="vd-keep">kept</span>' : '<span class="vd-drop">dropped</span>');
  return `
    <section class="block vblock"><h2>How the model earned its terms — held-out validation on the ${R.comp_count} launched comps</h2>
    <table class="vtable">
      <thead><tr><th>Model</th><th class="num">Miss, leave-one-out</th><th class="num">Rank ρ</th><th class="num">Miss, walk-forward</th><th class="num">Rank ρ</th><th class="num">Gain (LOO / WF)</th><th>Verdict</th></tr></thead>
      <tbody>${rows.map((v) => `<tr><td>${esc(label(v))}</td><td class="num">${miss(v.loo.typical_miss)}</td><td class="num">${rho(v.loo.spearman)}</td><td class="num">${miss(v.walk_forward.typical_miss)}</td><td class="num">${rho(v.walk_forward.spearman)}</td><td class="num">${gain(v)}</td><td>${verdict(v)}</td></tr>`).join('')}</tbody>
    </table>
    <p class="vnote">Each comp’s market cap was hidden in turn (leave-one-out), or the model was fitted on the older half of dated comps and scored on the newer half (walk-forward, ${rows[1].walk_forward.train_n} train / ${rows[1].walk_forward.n} scored). The typical miss is the median multiple by which a prediction is off; the rule that kept or dropped each term is on the <a href="#/method">method page</a>. Each row’s P25–P75 is the middle half of the adopted model’s leave-one-out misses — the honest width of one prediction.</p>
    </section>`;
}

function renderBoard() {
  const cats = [...new Set(R.rows.map((r) => r.category ?? 'Uncategorised'))].sort();
  const chainCount = new Map();
  for (const r of R.rows) for (const c of r.chains) chainCount.set(c, (chainCount.get(c) || 0) + 1);
  const chains = [...chainCount.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c]) => c);
  const rows = boardRows();
  const A = R.accounting;
  const skips = R.rows.filter((r) => r.farm.verdict === 'skip').length;
  app.innerHTML = `
    <h1>Every protocol that <span class="accent">records no token yet</span>, ranked by what its launch could be worth</h1>
    <p class="lede">One sealed DefiLlama snapshot (as of ${esc(R.as_of)}). The model is a regression fitted to the snapshot’s own launched protocols and chosen by held-out validation — not a hand-set multiple.</p>
    <div class="stats">${[
      [A.population, 'protocols in the snapshot'],
      [A.ranked, 'ranked on this board'],
      [A.screened_out, 'record no token, screened out'],
      [A.mcap_recorded, `market cap recorded (${A.mcap_nonpositive} at $0 or less)`],
      [A.token_no_cap, 'token recorded, no market cap'],
      [`${R.watchlist_size} / ${R.watchlist_size}`, 'watchlist covered'],
    ].map(([v, t]) => `<div class="stat"><b>${v}</b><span>${t}</span></div>`).join('')}</div>
    ${validationTable()}
    ${checkLine()}
    <div class="controls">
      <label>Search<input type="search" id="f-q" placeholder="name or slug" value="${esc(boardState.q)}"></label>
      <label>Category<select id="f-cat"><option value="all">All categories</option>${cats.map((c) => `<option ${boardState.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Chain<select id="f-chain"><option value="all">All chains</option>${chains.map((c) => `<option ${boardState.chain === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Size<select id="f-band">${BANDS.map(([v, t]) => `<option value="${v}" ${boardState.band === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" id="f-wl" ${boardState.wl ? 'checked' : ''}> Watchlist only</label>
      <span class="count">${rows.length} shown</span>
    </div>
    <table>
      <thead><tr>
        ${th('#', 'rank', 'num')}
        ${th('Protocol', 'name')}
        <th>Category</th>
        ${th('TVL', 'tvl', 'num')}
        ${th('7d', 'change', 'num')}
        ${th('Age', 'age', 'num')}
        ${th('Model ratio', 'ratio', 'num')}
        ${th('Implied value', 'implied', 'num')}
        <th class="num">P25 – P75</th>
        <th class="num">Farm</th>
      </tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
        <td class="rank num">${r.rank}</td>
        <td><a class="pname" href="#/p/${esc(r.slug)}">${esc(r.name)}</a>${r.on_watchlist ? '<span class="wl">WATCHLIST</span>' : aboveFloor(r) ? '<span class="wl af">ABOVE FLOOR — NOT ON WATCHLIST</span>' : ''}<span class="slug">${esc(r.slug)}</span></td>
        <td class="cat">${esc(r.category ?? '—')}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num ${pctCls(r.change_7d)}">${fmtPct(r.change_7d)}</td>
        <td class="num">${fmtAge(r.age_days)}</td>
        <td class="num mult">${fmtMult(r.model.predicted_ratio)}</td>
        <td class="num implied">${fmtUsd(r.implied_value_usd)}</td>
        <td class="num band">${fmtUsd(r.implied_p25_usd)} – ${fmtUsd(r.implied_p75_usd)}</td>
        <td class="num"><span class="vchip ${r.farm.verdict}">${r.farm.verdict.toUpperCase()}</span> ${fmtUsd(r.farm.ticket_usd)} · ${r.farm.weeks}w</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>
    <p class="lede" style="margin-top:12px">Open any protocol for its value breakdown and farm plan. Farm verdicts: ${R.board_size - skips} plans pay for themselves at the model’s own values; ${skips} are marked skip, with the arithmetic shown. The ${R.live_size} launched protocols are <a href="#/live">kept apart</a>; the build is on the <a href="#/method">method page</a>.</p>`;

  const rerender = () => renderBoard();
  const on = (id, ev, fn) => document.getElementById(id).addEventListener(ev, (e) => { fn(e); rerender(); });
  on('f-q', 'input', (e) => { boardState.q = e.target.value.trim().toLowerCase(); });
  on('f-cat', 'change', (e) => { boardState.cat = e.target.value; });
  on('f-chain', 'change', (e) => { boardState.chain = e.target.value; });
  on('f-band', 'change', (e) => { boardState.band = e.target.value; });
  on('f-wl', 'change', (e) => { boardState.wl = e.target.checked; });
  for (const el of app.querySelectorAll('th.sortable')) {
    el.addEventListener('click', () => {
      const k = el.getAttribute('data-sort');
      if (boardState.sort === k) boardState.dir *= -1;
      else { boardState.sort = k; boardState.dir = k === 'name' ? 1 : -1; if (k === 'rank') boardState.dir = 1; }
      rerender();
    });
  }
  const q = document.getElementById('f-q');
  if (boardState.q !== '') { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

/* ------------------------------------------------------------------ detail */

function renderDetail(slug) {
  const r = bySlug.get(slug);
  if (r === undefined) {
    app.innerHTML = `<p class="back"><a href="#/">← Board</a></p><h1>Not on the board</h1>
      <p class="lede">No ranked protocol carries the slug <code>${esc(slug)}</code>. It may already trade a token —
      see the <a href="#/live">launched set</a> — or sit outside the clean pre-token screen.</p>`;
    return;
  }
  const m = r.model;
  const tag = r.on_watchlist
    ? '<span class="tag">on the snapshot watchlist</span>'
    : aboveFloor(r)
      ? '<span class="tag">above the $50M floor — left off the watchlist by the house screen</span>'
      : '<span class="tag">below the watchlist floor — found by the radar</span>';
  const recomputed =
    check.fit !== undefined
      ? (() => { const s = M.scoreRow(check.fit, check.band, r, R.as_of); return s.implied_value_usd === r.implied_value_usd ? ` Recomputed on this page just now: ${fmtFull(s.implied_value_usd)} — agrees.` : ` Recomputed on this page just now: ${fmtFull(s.implied_value_usd)} — DISAGREES with the board.`; })()
      : '';
  const levelLine =
    m.category_comps >= R.constants.category_min_comps
      ? `a level fitted from ${m.category_comps} launched ${esc(m.category)} comps`
      : m.category_comps > 0
        ? `only ${m.category_comps} launched ${esc(m.category)} comp${m.category_comps === 1 ? '' : 's'} — under the ${R.constants.category_min_comps}-comp minimum, so no category level`
        : `no launched ${esc(m.category)} comps, so no category level`;
  app.innerHTML = `
    <p class="back"><a href="#/">← Board</a></p>
    <div class="dhead"><h1>${esc(r.name)}</h1>
      <span class="tag">rank #${r.rank} of ${R.board_size}</span>
      ${tag}
    </div>
    <p class="lede">${esc(r.category ?? 'Uncategorised')} · ${esc(r.chains.join(', ') || 'no chains recorded')} · records no token in the snapshot of ${esc(R.as_of)}.</p>
    <div class="grid">
      <div class="card"><h3>Implied value</h3><div class="big">${fmtUsd(r.implied_value_usd)}</div><p>middle half of the model’s misses: ${fmtUsd(r.implied_p25_usd)} – ${fmtUsd(r.implied_p75_usd)}</p></div>
      <div class="card"><h3>TVL</h3><div class="big">${fmtUsd(r.tvl_usd)}</div><p>seven-day change <span class="${pctCls(r.change_7d)}">${fmtPct(r.change_7d)}</span></p></div>
      <div class="card"><h3>Tracked, no token recorded</h3><div class="big">${fmtAge(r.age_days)}</div><p>${r.listed_at ? `tracked by DefiLlama since ${esc(r.listed_at)}` : 'no start date in the record'}</p></div>
      <div class="card"><h3>Model ratio</h3><div class="big">${fmtMult(m.predicted_ratio)}</div><p>of TVL, from the fitted size line and ${levelLine}</p></div>
    </div>
    <section class="block"><h2>How this value is built</h2>
      <p class="eq">ln(implied ÷ TVL) = ${fmtSig(R.fit.size_intercept)} <span class="op">+</span> (${fmtSig(R.fit.size_slope)}) <span class="op">×</span> ln(${fmtFull(r.tvl_usd)}) <span class="op">+</span> ${fmtSig(m.category_level_ln)} category <span class="op">=</span> ${fmtSig(m.log_ratio)}<br>
      implied = ${fmtFull(r.tvl_usd)} <span class="op">×</span> ${fmtMult(m.predicted_ratio)} <span class="op">=</span> <span class="res">${fmtFull(r.implied_value_usd)}</span> <span class="band">(P25 ${fmtFull(r.implied_p25_usd)} – P75 ${fmtFull(r.implied_p75_usd)})</span></p>
      <p>The size line is fitted on the ${R.comp_count} launched comps; the category level is the median of what the size line missed for this category’s comps, shrunk toward zero by their count. Growth and age were offered and dropped by validation — the table is on the board.${recomputed} The full model is on the <a href="#/method">method page</a>.</p>
    </section>
    <section class="block"><h2>Farm plan — verdict: ${esc(r.farm.verdict)}${r.farm.adjusted ? ` (adjusted: ${esc(r.farm.adjusted.replace('+', ' + '))})` : ''}</h2>
      <p>Total cost ${fmtUsd(r.farm.total_cost_usd)} (${fmtUsd(r.farm.total_gas_usd)} of gas on ${esc(r.farm.chain)} plus ${fmtUsd(r.farm.capital_cost_usd)} of capital cost) against a pro-rata take of ${fmtUsd(r.farm.expected_take_usd)} at the model’s value — break-even ${r.farm.breakeven_pct}%. Every step states its cost and its time.</p>
      <ol class="plan">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </section>`;
}

/* ------------------------------------------------------------------ live */

function liveTable(list) {
  return `<table>
      <thead><tr><th>Protocol</th><th>Token</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap ÷ TVL</th><th class="num">7d</th></tr></thead>
      <tbody>${list
        .map(
          (p) => `<tr>
        <td><span class="pname">${esc(p.name)}</span><span class="slug">${esc(p.slug)}</span></td>
        <td class="cat">${esc(p.symbol ?? '—')}</td>
        <td class="cat">${esc(p.category ?? '—')}</td>
        <td class="num">${fmtUsd(p.tvl_usd)}</td>
        <td class="num implied">${fmtUsd(p.mcap_usd)}</td>
        <td class="num mult">${fmtMult(p.mcap_tvl)}</td>
        <td class="num ${pctCls(p.change_7d)}">${fmtPct(p.change_7d)}</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>`;
}

function renderLive() {
  const pos = R.live.filter((p) => p.mcap_usd > 0);
  const zero = R.live.filter((p) => p.mcap_usd <= 0);
  app.innerHTML = `
    <h1>Already launched — <span class="accent">set aside, never ranked</span></h1>
    <p class="lede">These ${R.live_size} protocols already trade a token with a recorded market cap, so they are kept out of the pre-token ranking and shown at the market's own values. They are also the model's evidence: the ${R.comp_count} of them with a positive cap, TVL above zero and no CEX category are the comps the regression is fitted on.</p>
    <h2 class="subh">Recorded market cap above zero (${pos.length})</h2>
    ${liveTable(pos)}
    <h2 class="subh">Recorded market cap of $0 or less (${zero.length}) — never used as comps</h2>
    <p class="lede">A recorded cap of zero is a record, not a price: the fitted model never learns from these rows.</p>
    ${liveTable(zero)}`;
}

/* ------------------------------------------------------------------ method */

function renderMethod() {
  const C = R.constants;
  const A = R.accounting;
  const F = R.farm_constants;
  app.innerHTML = `
    <h1>Method — <span class="accent">how the radar ranks</span></h1>
    <p class="lede">Model <b>${esc(R.model_version)}</b>, run on the sealed snapshot of ${esc(R.as_of)} (${esc(R.source)}).
    Everything below is computed from that file's ten fields per protocol; no name is special-cased and no figure comes from outside it.</p>

    <div class="method">
    <h2>1 · The whole snapshot, accounted for</h2>
    <p>The snapshot’s <b>${A.population} protocols</b> fall into exactly four lanes: <b>${A.ranked} ranked</b> on the board (the watchlist’s
    ${R.watchlist_size} in full, plus ${A.ranked - R.watchlist_size} more found below it); <b>${A.screened_out} record no token but are screened out</b>
    by §2 (versioned names, wrapped / staked / bridged products, exchange products); <b>${A.mcap_recorded} with a market cap recorded</b>,
    already launched and set aside — ${A.mcap_nonpositive} of them at $0 or less, never used as comps; and <b>${A.token_no_cap} with a token
    recorded but no market cap</b> beside it, neither ranked nor comps. The board’s stat strip carries the same four numbers.</p>

    <h2>2 · Who is on the board</h2>
    <p>A protocol is ranked when it <b>records no token</b> (market cap, CoinGecko id and ticker all null), its name carries no
    version marker (a trailing “ V2”, “ v3”, “ 2.0” marks a pool of another protocol), and it is not a wrapped, staked or bridged
    product of a token that already trades: its category is not Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked
    BTC or CEX, its name holds no whole word “wrapped”, “staked” or “staking”, and it does not begin with an exchange's name.
    That screen — the watchlist's own rule with the $50M floor removed — leaves <b>${R.board_size} protocols</b> of ${R.population_size}.
    Of them, ${R.rows.filter(aboveFloor).length} sit at or above the floor yet are not on the watchlist; the board tags them
    “above floor — not on watchlist”, and their farm plans carry no launch-count wording.</p>
    <p class="note"><b>Stated plainly:</b> the snapshot carries no <code>parentProtocol</code> field, so a below-floor product of a traded
    token whose parentage only DefiLlama's full record shows can survive this screen. A protocol here <em>records</em> no token;
    whether it truly has none is a question the snapshot cannot answer.</p>

    <h2>3 · The value model</h2>
    <p><code>ln(implied ÷ TVL) = ${fmtSig(R.fit.size_intercept)} + (${fmtSig(R.fit.size_slope)}) × ln(TVL) + category level</code>, fitted by least squares
    on the <b>${R.comp_count} comps</b> — launched protocols with a recorded <em>positive</em> market cap, TVL above zero, CEX set aside —
    then <code>implied = round(TVL × exp(ln ratio))</code>. The category level is the median of the size line’s residuals for that
    category’s comps, shrunk toward zero as <code>n ÷ (n + ${C.category_shrinkage_k})</code>, and given only to categories with at least
    ${C.category_min_comps} comps. Terms were adopted one at a time under a rule fixed before scoring: a term stays only if its
    leave-one-out gain beats the 90th percentile of the gains of ${C.null_variants} meaningless hash terms refitted the same way, and
    its miss also shrinks walk-forward. The size line and the category level stayed; growth, age, and the meaningless term were
    dropped — age’s dated-subset gains (${R.validation.age_dated_check ? `${R.validation.age_dated_check.loo_gain_pct}% leave-one-out, ${R.validation.age_dated_check.walk_forward_gain_pct}% walk-forward on ${R.validation.age_dated_check.n} dated comps` : 'not measurable'}) were under the bar, so age is reported, not used.
    The previous hand-set model is the validation table’s first row, and loses to a constant. Each row’s P25–P75 is the middle half
    of the adopted model’s leave-one-out residuals (${fmtSig(Math.exp(R.fit.residual_q1_ln))}× to ${fmtSig(Math.exp(R.fit.residual_q3_ln))}× around the point value).</p>
    <p>The model itself is <code>dashboard/model.js</code>: the program that wrote board.json ran that file, and this page loads the
    same file and re-runs it — the board view reports the comparison. There is no second implementation.</p>

    <h2>4 · Category levels, in full</h2>
    <table>
      <thead><tr><th>Category</th><th class="num">Launched comps</th><th class="num">Median size-residual (ln)</th><th class="num">Level used (ln)</th></tr></thead>
      <tbody>${R.fit.categories
        .map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.comps}</td><td class="num">${fmtSig(c.median_residual_ln)}</td><td class="num mult">${fmtSig(c.level_ln)}</td></tr>`)
        .join('')}</tbody>
    </table>
    <p>Categories with fewer than ${C.category_min_comps} comps get a level of zero: the size line alone prices them.</p>

    <h2>5 · Farm plans</h2>
    <p>Each plan is built from the protocol's own record: its <b>category</b> writes the two working actions — matched on the whole
    category name, each with its transaction count (an approve plus the action is 2, a move is a withdrawal plus a deposit, a single
    call on an allowance already set is 1) — its <b>TVL band</b> sets the ticket ($50 under $10M, $100 to $50M, $150 to $250M, $250 to
    $1B, $500 above), and its <b>age</b> sets the calendar (6–10 weeks). Every plan is costed against the model’s own value: the
    ticket’s pro-rata take is <code>implied × ticket ÷ TVL</code>, and break-even is the share of that value that must reach depositors
    for the plan’s total cost — gas at the counted transactions, plus the ticket standing idle at ${(F.opportunity_rate * 100).toFixed(0)}% a year,
    a stated constant — to pay for itself. A plan past ${F.adjust_above_pct}% break-even is first moved to the cheapest chain in the
    protocol’s own list (named, with both totals), then to a slower rhythm; one still past ${F.farm_max_pct}% is a <b>skip</b>, and its
    steps say what to watch instead and the numbers that would change the verdict. Exit conditions are numbers too: TVL 30% under
    the snapshot’s, or the plan’s weeks gone with no points page and no announcement.</p>
    <table>
      <thead><tr><th>Gas tier</th><th class="num">Per transaction</th><th>Chains</th></tr></thead>
      <tbody>${R.gas_tiers.map((t) => `<tr><td>${esc(t.label)}</td><td class="num">$${t.usd.toFixed(2)}</td><td class="cat">${esc(t.chains.join(', '))}</td></tr>`).join('')}</tbody>
    </table>

    <h2>6 · Determinism</h2>
    <p>The program reads no clock and no random source; ages are counted from the snapshot's own as-of date. Two runs over the same
    snapshot write byte-identical output; the board's order is implied value descending, ties broken by TVL, then by slug.</p>
    </div>`;
}

/* ------------------------------------------------------------------ router */

function route() {
  const hash = location.hash || '#/';
  for (const a of document.querySelectorAll('[data-nav]')) a.classList.remove('on');
  const mark = (name) => { const el = document.querySelector(`[data-nav="${name}"]`); if (el) el.classList.add('on'); };
  if (hash.startsWith('#/p/')) { renderDetail(decodeURIComponent(hash.slice(4))); mark('board'); }
  else if (hash === '#/live') { renderLive(); mark('live'); }
  else if (hash === '#/method') { renderMethod(); mark('method'); }
  else { renderBoard(); mark('board'); }
  app.setAttribute('aria-busy', 'false');
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
route();
