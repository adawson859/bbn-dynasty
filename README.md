# BBN Dynasty Desk

A read-only valuation desk for the **BBN Dynasty** Sleeper NBA league: player and pick values, a lineup-aware
trade studio, a pick forecast that reprices with each proposed trade, starter-led acquisition ideas, a weekly
Lock-In advisor, player news, and an optional Grok hookup.

It only ever **reads** Sleeper's public API. It cannot set lineups, add/drop players, or send trades.

## Run it

**Easiest:** open `dist/bbn-dynasty.html` in any browser (double-click). It is one self-contained file.

**Developer mode** (Node 20+):

```bash
npm install
npm start        # http://localhost:5173
npm test         # 14 model tests
npm run build    # rebuild dist/bbn-dynasty.html
npm run snapshot # refresh tests/fixtures/snapshot.json from the live league
```

## Deploy

`dist/` is a static site with no server and no secrets. Any static host works:

- **Netlify Drop / Cloudflare Pages / Vercel:** drag the `dist` folder in.
- **GitHub Pages:** push the repo, set Pages to serve `/dist` (or copy `dist/index.html` to the root).

Settings, overrides and commissioner corrections are kept in the browser's local storage on each device.

## The model in brief

| Step | What it does | Inputs |
|---|---|---|
| FPPG | Scores stat lines with the league's Sleeper scoring; blends this-season per-game stats with the Rotowire projection and last season (weight grows with games played). Overrides / CSV win. | Sleeper `scoring_settings`, `/projections/nba/{season}`, `/stats/nba/{season}` |
| Lock-In | Locked value = mean + skill × game-to-game SD. SD from recent game logs when ≥5 games, else a labelled default. | `/stats/nba/{season}/{week}` |
| Availability | Injury status cuts this week and an assumed number of weeks only; future seasons are untouched. | Sleeper player `injury_status` |
| Dynasty value (DV) | Locked points above replacement, aged, discounted, summed over the horizon. In fantasy points — **not a market price**. | age from `birth_date`; assumptions |
| Lineups | Exact optimum over the legal slots (PG, SG, G, SF, PF, F, C, UTIL×2). | `roster_positions` |
| Trades | Re-optimizes both lineups before/after; revalues each roster by what it can actually start; shows naive sum only as a contrast; flags star-for-depth. | rosters |
| Season + lottery | Monte-Carlo of the real remaining schedule → record, playoffs, Max PF rank, lottery (35/27/21/17), slots 5–8 by playoff finish. Same random draws before and after a trade. | matchups, standings, Week 6 baselines |
| Picks | Slot odds follow the **original** team; value = odds × slot value; later drafts regress toward even odds. | `traded_picks`, assumptions |

Every assumption is adjustable under **Model & Data**, which also lists each data source, whether it loaded,
and which league rules are verified versus assumed.

## Known limits

- The constitution and commissioner tracker were not readable when this was built; rules marked ASSUMED in the app need checking.
- Official Max PF is not in Sleeper. The app shows a provisional proxy (Sleeper Max PF − Week 6 baseline) until you enter the commissioner's number.
- Projection, stats and game-log endpoints are undocumented and could change; failures are shown, never filled in.
- Pending trade offers are private in Sleeper; enter them by hand in Trade Studio ("This is an offer I received").
- The Grok connection is untested against a live key.

## Football (`/football`)

A second app for dynasty football leagues lives in `football/` and shares the engine in `src/model.js`.
Open `http://localhost:5173/football/` locally, or `/football/` on the hosted site.

- Enter a Sleeper **username**; every football league on that account loads, with a league switcher and an all-leagues overview.
- Scoring, roster slots, playoff size, taxi/IR and traded picks are read per league from Sleeper's public API (read-only).
- Values use positional replacement levels and position-specific age curves; young players are pulled toward Sleeper dynasty ADP.
- DynastyLeagueFootball rankings can be imported as a CSV file and are shown beside the model. The app never logs in to or scrapes DLF.
- Draft order (reverse standings vs reverse Max PF), playoff seeding and byes are **assumptions** until checked against each league's constitution.
- `node scripts/snapshot-nfl.mjs <username>` saves a fixture for the live-data tests in `tests/football.test.js`.
