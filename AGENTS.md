# Working on Red Ballroom

Red Ballroom serves parts of [showcase](https://github.com/rubys/showcase), a Rails app, from
showcase's own SQLite databases, in Blood on [Blood Red](https://github.com/rubys/blood-red). The
README says what is ported, how it was checked, and every difference from showcase that was kept.

## Read first

1. Blood's skill: `skills/blood/SKILL.md` in anomalyco/blood (or `blood guide`).
2. Blood Red's skill: `skills/blood-red/SKILL.md` in rubys/blood-red (a checkout usually sits at
   `../blood-red`). Transactions, broadcasts, routes and JSON bodies are explained there. If
   `package.blood` pins an older commit, check that what it shows exists at that commit.
3. `README.md`, especially "Differences from showcase".

## Who owns what

- **showcase owns the schema and the data.** Nothing here creates or migrates a table. A struct in
  `src/models.blood` describes a table Rails defines.
- **Blood Red gets what any app would need**; what's specific to showcase stays here. A Blood Red
  change means a new pinned commit in **both** `package.blood` and `worker/package.blood`, then
  `blood pkg lock`.
- **Problems in Blood go upstream as issues** on anomalyco/blood (it takes issues, not pull
  requests). Name the issue in the code or README where you work around it.
- **Bugs found in showcase:** tell the user. Whether and how to fix showcase is their call.

## Build and run

```sh
blood test                                         # the app's unit tests
blood build --dev showcase.main -o bin/showcase
DATABASE=~/git/showcase/db/2025-boston.sqlite3 bin/showcase    # http://localhost:3000/public/counter
worker/build                                       # the WebAssembly build, copied into public/
```

The README's "Run it" section lists the environment variables and how to use showcase's assets.

## The rule: every change is compared with Rails

Rails, queried live, is the reference. A page or write isn't done until a comparison over the
database copies agrees with Rails, or the difference is recorded in the README with its reason.

| Script | Compares |
|---|---|
| `bin/compare` | the counter and the public heat list |
| `bin/compare-pages` | the judges' heat lists and heat pages |
| `bin/compare-json` | the scoring app's JSON reads |
| `bin/compare-writes` | scoring writes: responses, the `scores` table, and broadcasts |
| `bin/compare-settings` | the heat list's sort and assignment settings |
| `bin/compare-finals` | ranks written when finals are opened |
| `bin/compare-offline` | `GET /offline/:judge/data` and `POST /offline/:judge/changes` |
| `bin/time-oracle`, `bin/date-oracle` | regenerate `src/times_tests.blood` and `src/ruby_date_tests.blood` from showcase |

- Each takes database paths and copies them first. Use `--out DIR` (in your scratchpad) to keep
  results and diffs; `SHOWCASE` names the showcase checkout (default `~/git/showcase`).
- **Which databases:** only events named in showcase's `db/index.sqlite3` are live (a join of
  `showcases` and `locations`); other files in `db/` are leftovers. Rails refuses copies whose
  schema predates showcase's: that's expected, not a failure here.
- **Full runs are slow:** split the list into about six shards and run them in parallel.
- **Through the WebAssembly:** set `BLOOD_SHOWCASE=worker/bin/showcase-wasm`. It answers from the
  WebAssembly build loaded from the native server's JSON, and uploads changes after each request.
  Broadcasts are compared only natively.

### Harness facts that aren't obvious

- `bin/rails-json` and friends run Rails in-process and **roll back** each request (showing a
  final creates scores); exceptions become 500s.
- `bin/schema-check.rb` refuses a copy missing a table or column of showcase's schema and adds
  missing indexes, since `index_heats_on_number` changes SQLite's row order.
- The Rails side copies showcase's `db/index.sqlite3` beside each copy, or `User` fails.
- `bin/stable-sort.rb` makes Ruby's `sort_by` stable on macOS, as it is on Linux in production.
- Finals deal missing ranks with `Array#shuffle`. For comparing, the Rails scripts patch shuffle to
  identity, and this app reads `RED_BALLROOM_COMPARE` (set: deal in order; `writes`: also keep
  them). With it set, the app also writes each broadcast to stderr for `bin/broadcasts.rb`.

## Don'ts

- Don't `git stash` or switch branches while comparisons run: they read `worker/` files as each
  database starts.
- Don't leave showcase's `public/assets` in the showcase checkout after capturing a head (see the
  README): Rails in development would serve those copies instead of its sources.
- Don't trust SQLite's row order where Rails' order matters: break ties explicitly, as showcase
  now does (by id).

## Layout

- `src/app.blood`: the routes (`@derive(red.Routes)`) and the actions behind them.
- `src/models.blood`: rows read from showcase's tables. `src/score.blood`: every write to
  `scores`, through showcase's `Score` callbacks.
- `src/agenda.blood`, `src/ballrooms.blood`, `src/times.blood`, `src/ruby_date.blood`: showcase's
  `generate_agenda`, ballroom assignment, and its readings of free-text times and dates.
- `src/heatlist.blood`, `src/heat_page.blood`, `src/heat_view.blood`, `src/finals.blood`,
  `src/views.blood`: the judges' pages and the counter.
- `src/scoring.blood`, `src/heats_data.blood`: the scoring app's JSON.
- `src/offline.blood`, `worker/`: the app in a browser's service worker, from WebAssembly.
- `bin/`: the comparisons and oracles above.

Each page is queries filling a plain struct, then a render function that reads only the struct.
Keep it that way: both the server and the WebAssembly build reuse it.
