# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A radar for token launches that have not happened yet. From one sealed DefiLlama snapshot it finds
every protocol that **records no token** and is not a wrapped, staked or bridged product of one that
already trades, ranks them by an implied launch value built only from the snapshot's own figures,
and gives each one a concrete farm plan — then renders the whole board as a static dashboard with a
detail view per protocol, a separate view of the already-launched set, and a method page that shows
the model's arithmetic in full.

The model, in one line:

```
ln(implied / TVL) = size line (intercept + slope × ln TVL) + category level
```

The value model is **fitted** to the snapshot's own launched protocols — the comps: a recorded
positive market cap, TVL > 0, CEX set aside (119 protocols) — with `ln(market cap / TVL)` as the
target. Terms were offered one at a time and kept only if they earned their place under two
validations (leave-one-out, and walk-forward from the older half of the dated comps to the newer
half): a term stays only if its leave-one-out typical-miss gain beats the 90th percentile of the
gains of 48 meaningless terms (numbers hashed from the slug, refitted the same way) and its miss
also shrinks walk-forward. On this snapshot:

- **Size line** — kept. The market pays a smaller multiple per TVL dollar as TVL grows:
  intercept 7.7881, slope −0.5279 (a typical miss of ×3.36 leave-one-out, against ×4.94 for
  giving every protocol the same median ratio).
- **Category level** — kept. The median size-residual of the protocol's own category, shrunk
  toward 0 by comp count (`n / (n + 6)`); categories with fewer than 3 comps get no level.
- **Seven-day growth, age since listing, and the meaningless term** — measured, and rejected:
  growth widened the miss under both validations; age and the meaningless term gained less
  (+3.0% and +2.6% leave-one-out) than the bar the meaningless terms set (+3.3%). The full
  table, including the previous hand-set formula scored on the same folds (×5.47 — worse than
  the constant model), ships in `data.js` and on the method page.

Every board row carries its own breakdown and a P25–P75 band from the model's leave-one-out
residuals (×0.31 to ×3.46), so any figure on the page can be checked by hand — and the width of
the band is part of the answer, not a footnote.

## Run it

Node 22, standard library only, no network:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` (copied from this repository) and
`dossier.json` (via `vendor/makefun-board.ts`) into the output directory. The run is deterministic:
two runs over the same snapshot write identical bytes.

## Layout

- `main.ts` — the entry program: snapshot in, outputs out.
- `lib/model.ts` — the screen, the board, the farm plans, the gate self-check.
- `lib/fit.ts` — the fitted value model: the term ladder, both validations, the meaningless-term bar.
- `dashboard/` — the static page (board, per-protocol detail, launched set, method). It renders
  from `data.js` beside it with no network, and its farm plans are board.json's, word for word.
- `vendor/makefun-board.ts` — make.fun's dossier library, vendored as the bounty requires.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
