/* Token Launch Radar — the page. Reads window.RADAR (written by main.ts from the same rows as
   board.json, farm plans included verbatim) and renders four views by hash route:
   #/ the board, #/p/<slug> one protocol, #/live the launched set, #/method the model.
   No framework, no fetch, no network: everything renders from the data script beside it. */
'use strict';

const R = window.RADAR;
const app = document.getElementById('app');
const bySlug = new Map(R.rows.map((r) => [r.slug, r]));

/* The nav carries the counts, so every view — and every screenshot — shows the split at a glance. */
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
const fmtPct = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const fmtAge = (d) => (d === null || d === undefined ? 'unknown' : d >= 730 ? `${(d / 365).toFixed(1)} yrs` : `${d} days`);
const fmtMult = (n) => `${n.toFixed(2)}×`;
const pctCls = (n) => (n === null || n === undefined || n === 0 ? '' : n > 0 ? 'pos' : 'neg');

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
    mult: (r) => r.model.category_multiple,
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

function renderBoard() {
  const cats = [...new Set(R.rows.map((r) => r.category ?? 'Uncategorised'))].sort();
  const chainCount = new Map();
  for (const r of R.rows) for (const c of r.chains) chainCount.set(c, (chainCount.get(c) || 0) + 1);
  const chains = [...chainCount.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c]) => c);
  const rows = boardRows();
  const top = R.rows[0];
  app.innerHTML = `
    <h1>Every protocol that <span class="accent">records no token yet</span>, ranked by what its launch could be worth</h1>
    <p class="lede">One sealed DefiLlama snapshot (as of ${esc(R.as_of)}): ${R.population_size} protocols at $5M of TVL or more.
    This board ranks the ${R.board_size} that record no token and are not a wrapped, staked or bridged product of one that trades —
    the snapshot's ${R.watchlist_size}-strong watchlist in full, and every clean protocol below its $50M floor.
    Each row shows its value arithmetic and carries its own farm plan.</p>
    <div class="stats">
      <div class="stat"><b>${R.board_size}</b><span>ranked pre-token</span></div>
      <div class="stat"><b>${R.watchlist_size} / ${R.watchlist_size}</b><span>watchlist covered</span></div>
      <div class="stat"><b>${esc(top.name)}</b><span>top of the board · ${fmtUsd(top.implied_value_usd)}</span></div>
      <div class="stat"><b>${R.live_size}</b><span>already launched, set aside</span></div>
      <div class="stat"><b>${R.comp_count}</b><span>launched comps in the model</span></div>
    </div>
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
        <th class="hide-s">Chains</th>
        ${th('TVL', 'tvl', 'num')}
        ${th('7d', 'change', 'num')}
        ${th('Age', 'age', 'num')}
        ${th('Cat. ×', 'mult', 'num')}
        ${th('Implied value', 'implied', 'num')}
        <th class="num">Farm</th>
      </tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
        <td class="rank num">${r.rank}</td>
        <td><a class="pname" href="#/p/${esc(r.slug)}">${esc(r.name)}</a>${r.on_watchlist ? '<span class="wl">WATCHLIST</span>' : ''}<span class="slug">${esc(r.slug)}</span></td>
        <td class="cat">${esc(r.category ?? '—')}</td>
        <td class="chains hide-s">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
        <td class="num">${fmtUsd(r.tvl_usd)}</td>
        <td class="num ${pctCls(r.change_7d)}">${fmtPct(r.change_7d)}</td>
        <td class="num">${fmtAge(r.age_days)}</td>
        <td class="num mult">${fmtMult(r.model.category_multiple)}</td>
        <td class="num implied">${fmtUsd(r.implied_value_usd)}</td>
        <td class="num" title="Farm plan: ${fmtUsd(r.farm.ticket_usd)} ticket over ${r.farm.weeks} weeks, about ${r.farm.total_gas_usd < 1 ? `$${r.farm.total_gas_usd.toFixed(2)}` : fmtUsd(r.farm.total_gas_usd)} of gas in total">${fmtUsd(r.farm.ticket_usd)} · ${r.farm.weeks}w</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>
    <p class="lede" style="margin-top:12px">Open any protocol for its full value breakdown and farm plan. The ${R.live_size} protocols whose token
    already trades are <a href="#/live">kept apart</a> at the market's own values; how the ranking is built is on the <a href="#/method">method page</a>.</p>`;

  const rerender = () => renderBoard();
  document.getElementById('f-q').addEventListener('input', (e) => { boardState.q = e.target.value.trim().toLowerCase(); rerender(); });
  document.getElementById('f-cat').addEventListener('change', (e) => { boardState.cat = e.target.value; rerender(); });
  document.getElementById('f-chain').addEventListener('change', (e) => { boardState.chain = e.target.value; rerender(); });
  document.getElementById('f-band').addEventListener('change', (e) => { boardState.band = e.target.value; rerender(); });
  document.getElementById('f-wl').addEventListener('change', (e) => { boardState.wl = e.target.checked; rerender(); });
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
  const medianLine =
    m.category_comps > 0
      ? `the median market-cap/TVL of ${m.category_comps} launched ${esc(m.category)} protocol${m.category_comps === 1 ? '' : 's'} is ${m.category_median_ratio.toFixed(3)}, shrunk toward the global median ${R.global_median_ratio.toFixed(3)}`
      : `no launched ${esc(m.category)} protocol carries a market cap, so the global median ${R.global_median_ratio.toFixed(3)} stands in`;
  app.innerHTML = `
    <p class="back"><a href="#/">← Board</a></p>
    <div class="dhead"><h1>${esc(r.name)}</h1>
      <span class="tag">rank #${r.rank} of ${R.board_size}</span>
      ${r.on_watchlist ? '<span class="tag">on the snapshot watchlist</span>' : '<span class="tag">below the watchlist floor — found by the radar</span>'}
    </div>
    <p class="lede">${esc(r.category ?? 'Uncategorised')} · ${esc(r.chains.join(', ') || 'no chains recorded')} · records no token in the snapshot of ${esc(R.as_of)}.</p>
    <div class="grid">
      <div class="card"><h3>Implied value</h3><div class="big">${fmtUsd(r.implied_value_usd)}</div><p>what a token launch could be worth, by the model below</p></div>
      <div class="card"><h3>TVL</h3><div class="big">${fmtUsd(r.tvl_usd)}</div><p>seven-day change <span class="${pctCls(r.change_7d)}">${fmtPct(r.change_7d)}</span></p></div>
      <div class="card"><h3>Running with no token</h3><div class="big">${fmtAge(r.age_days)}</div><p>${r.listed_at ? `tracked by DefiLlama since ${esc(r.listed_at)}` : 'no start date in the record; priced at the board’s median known age'}</p></div>
      <div class="card"><h3>Category multiple</h3><div class="big">${fmtMult(m.category_multiple)}</div><p>${medianLine}</p></div>
    </div>
    <section class="block"><h2>How this value is built</h2>
      <p class="eq">${fmtUsd(r.tvl_usd)} TVL <span class="op">×</span> ${fmtMult(m.category_multiple)} category <span class="op">×</span> ${fmtMult(m.growth_multiplier)} growth <span class="op">×</span> ${fmtMult(m.maturity_multiplier)} maturity <span class="op">=</span> <span class="res">${fmtUsd(r.implied_value_usd)}</span></p>
      <p>Growth: the seven-day TVL change used is ${m.growth_pct.toFixed(1)}% (clamped to ${R.constants.growth_floor}%…+${R.constants.growth_cap}%, an unreported change counts as 0), and each point of it moves value by 1/${R.constants.growth_divisor}.
      Maturity: ${r.age_days === null ? `no start date is recorded, so it takes the multiplier at the board's median known age (${R.median_age_days} days)` : `${r.age_days} days of running with no token, on a scale that saturates at ${R.constants.maturity_days} days`}.
      The full model, with every category's multiple, is on the <a href="#/method">method page</a>.</p>
    </section>
    <section class="block"><h2>Farm plan</h2>
      <p>Six steps, each with what it costs and how long it takes. The ticket and the gas follow this protocol's own size and chain; the actions follow its category.</p>
      <ol class="plan">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </section>`;
}

/* ------------------------------------------------------------------ live */

function renderLive() {
  app.innerHTML = `
    <h1>Already launched — <span class="accent">set aside, never ranked</span></h1>
    <p class="lede">These ${R.live_size} protocols already trade a token with a recorded market cap, so the board shows the market's own
    value for them instead of a model's guess, and keeps them out of the pre-token ranking. They are also the model's evidence:
    their market-cap/TVL ratios are the comps every category multiple is built from (CEX set aside — an exchange's token prices the exchange).</p>
    <table>
      <thead><tr><th>Protocol</th><th>Token</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap ÷ TVL</th><th class="num">7d</th></tr></thead>
      <tbody>${R.live
        .map(
          (p) => `<tr>
        <td><span class="pname">${esc(p.name)}</span><span class="slug">${esc(p.slug)}</span></td>
        <td class="cat">${esc(p.symbol ?? '—')}</td>
        <td class="cat">${esc(p.category ?? '—')}</td>
        <td class="num">${fmtUsd(p.tvl_usd)}</td>
        <td class="num implied">${fmtUsd(p.mcap_usd)}</td>
        <td class="num mult">${p.mcap_tvl.toFixed(2)}×</td>
        <td class="num ${pctCls(p.change_7d)}">${fmtPct(p.change_7d)}</td>
      </tr>`,
        )
        .join('')}</tbody>
    </table>`;
}

/* ------------------------------------------------------------------ method */

function renderMethod() {
  const C = R.constants;
  app.innerHTML = `
    <h1>Method — <span class="accent">how the radar ranks</span></h1>
    <p class="lede">Model <b>${esc(R.model_version)}</b>, run on the sealed snapshot of ${esc(R.as_of)} (${esc(R.source)}).
    Everything below is computed from that file's ten fields per protocol; no name is special-cased and no figure comes from outside it.</p>

    <div class="method">
    <h2>1 · Who is on the board</h2>
    <p>A protocol is ranked when it <b>records no token</b> (market cap, CoinGecko id and ticker all null), its name carries no
    version marker (a trailing “ V2”, “ v3”, “ 2.0” and the like mark a pool of another protocol), and it is not a wrapped, staked or
    bridged product of a token that already trades: its category is not Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking,
    Restaked BTC or CEX, its name holds no whole word “wrapped”, “staked” or “staking”, and it does not begin with an exchange's name.
    That screen — the watchlist's own rule with the $50M size floor removed — leaves <b>${R.board_size} protocols</b> of ${R.population_size}.
    The snapshot's ${R.watchlist_size} watchlist slugs are on the board in full, floor first: coverage is a gate, not a result.</p>
    <p class="note"><b>Stated plainly:</b> the snapshot carries no <code>parentProtocol</code> field, so a below-floor product of a traded
    token whose parentage only DefiLlama's full record shows can survive this screen. The board claims the record, not the world:
    a protocol here <em>records</em> no token; whether it truly has none is a question the snapshot cannot answer.</p>

    <h2>2 · The value model</h2>
    <p><code>implied = TVL × category multiple × growth multiplier × maturity multiplier</code>, rounded to whole dollars.</p>
    <ul>
      <li><b>Category multiple.</b> What the market already pays per TVL dollar for a launched token in the same line of work.
      Comps are the ${R.comp_count} launched protocols with a recorded market cap (CEX aside), each ratio capped at ${R.constants.ratio_cap} so one
      micro-cap comp cannot price a whole category. A category's raw figure is its median
      cap/TVL; with only a handful of comps per category, the median is shrunk toward the global median ${R.global_median_ratio.toFixed(3)}:
      <code>multiple = (n × category median + ${C.shrinkage_k} × global median) / (n + ${C.shrinkage_k})</code>, held inside
      [${C.multiple_min}, ${C.multiple_max}]. A category with no comps takes the global median. Every row carries its own multiple and comp count.
      Where the constants come from: the global median ${R.global_median_ratio.toFixed(3)} is the measured median cap/TVL of the ${R.comp_count} launched
      protocols with a recorded market cap, CEX excluded — an exchange's token prices the exchange, not a launch — and each ratio is capped at
      ${C.ratio_cap} before any median is taken. The shrinkage weight k = ${C.shrinkage_k} means a category's own median outweighs the global one
      only once the category has more than ${C.shrinkage_k} comps; below that, the global median still anchors it.</li>
      <li><b>Growth multiplier.</b> <code>1 + clamp(change_7d, ${C.growth_floor}, +${C.growth_cap}) / ${C.growth_divisor}</code> — a hot week adds at most 40%, a collapsing one costs at most 20%. Unreported change counts as 0.</li>
      <li><b>Maturity multiplier.</b> <code>${C.maturity_base} + ${C.maturity_span} × min(age, ${C.maturity_days} days) / ${C.maturity_days}</code> — the longer a protocol has run with no token, the more a launch is worth; five years saturates it. No recorded start date takes the multiplier at the median known age of the board's dated protocols (${R.median_age_days} days, ${R.maturity_unknown_multiplier.toFixed(2)}×): an unknown age is priced as typical, never as better than a dated young protocol.</li>
    </ul>
    <h2>3 · Category multiples, in full</h2>
    <table>
      <thead><tr><th>Category</th><th class="num">Launched comps</th><th class="num">Median cap ÷ TVL</th><th class="num">Multiple used</th></tr></thead>
      <tbody>${R.categories
        .map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.comps}</td><td class="num">${c.median_ratio === null ? '—' : c.median_ratio.toFixed(3)}</td><td class="num mult">${c.multiple.toFixed(3)}×</td></tr>`)
        .join('')}</tbody>
    </table>
    <p>Categories ranked on the board but absent here have no launched comp with a recorded market cap; their rows use the global median ${R.global_median_ratio.toFixed(3)} and say so on their detail page.</p>

    <h2>4 · Farm plans</h2>
    <p>Each plan is six steps built from the protocol's own record: its <b>category</b> writes the two working actions, its <b>first chain</b>
    sets the gas in every cost, its <b>TVL band</b> sets the ticket ($50 under $10M of TVL, $100 to $50M, $150 to $250M, $250 to $1B, $500 above),
    and its <b>age</b> sets the calendar (6–10 weeks of visible history). The week's TVL direction and the protocol's age band steer the
    wording of the setup, the weekly rhythm, the hold and the watch, so no two bands read alike. Each plan states its total gas and that
    total as a share of its ticket, and flags any plan whose per-action gas runs to a tenth or more of the ticket. In every step, hands-on
    work and elapsed time are stated apart. The plan printed on a detail page is the plan in board.json, word for word.</p>
    <table>
      <thead><tr><th>Gas tier</th><th class="num">Per action</th><th>Chains</th></tr></thead>
      <tbody>${R.gas_tiers.map((t) => `<tr><td>${esc(t.label)}</td><td class="num">$${t.usd.toFixed(2)}</td><td class="cat">${esc(t.chains.join(', '))}</td></tr>`).join('')}</tbody>
    </table>

    <h2>5 · Determinism</h2>
    <p>The program reads no clock and no random source; ages are counted from the snapshot's own as-of date. Two runs over the same
    snapshot write byte-identical output, and the board's order is the model's claim: implied value descending, ties broken by TVL, then by slug.</p>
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
