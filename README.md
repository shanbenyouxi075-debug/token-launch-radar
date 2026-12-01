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
implied = TVL × category multiple × growth multiplier × maturity multiplier
```

- **Category multiple** — the median market-cap/TVL of the snapshot's launched protocols in the
  same category (CEX aside; each comp ratio capped at 3.0 so one micro-cap cannot price a whole
  category), shrunk toward the global median by comp count:
  `(n × category median + 6 × global median) / (n + 6)`, held inside [0.03, 2.50]. A category with
  no comps takes the global median.
- **Growth multiplier** — `1 + clamp(change_7d, −50, +100) / 250`.
- **Maturity multiplier** — `0.72 + 0.28 × min(age_days, 1825) / 1825`, age counted from the
  snapshot's own `as_of` date; a protocol with no recorded start date takes the multiplier at
  the median known age of the board's dated protocols, so an unknown age is priced as typical,
  never as better than a dated young protocol.

Every board row carries its own breakdown, so any figure on the page can be checked by hand.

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
- `lib/model.ts` — the screen, the comps, the value model, the farm plans, the gate self-check.
- `dashboard/` — the static page (board, per-protocol detail, launched set, method). It renders
  from `data.js` beside it with no network, and its farm plans are board.json's, word for word.
- `vendor/makefun-board.ts` — make.fun's dossier library, vendored as the bounty requires.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
