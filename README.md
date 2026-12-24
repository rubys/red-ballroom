# Red Ballroom

[showcase](https://github.com/rubys/showcase) is a Rails app that runs ballroom dance competitions:
entries, heat schedules, judging, scores and invoices, with one SQLite database for each event.
Red Ballroom serves parts of showcase from those same databases, in
[Blood](https://github.com/anomalyco/blood), using [Blood Red](https://github.com/rubys/blood-red).

It's an experiment: can a new language carry a real application, not just a demo? If it can't, the
point is to learn why. Claude wrote most of the code.

## How the three fit together

- **showcase** owns everything: the schema, the migrations, the admin pages and the data. Red
  Ballroom never creates or migrates a table, and its pages are compared with what showcase renders.
- **Blood Red** is a small Rails-like framework. When Red Ballroom needs something general, such as
  read-only model fields, routes outside the resource actions, or the `turbo_cable` protocol, it
  goes into Blood Red. Everything that's specific to showcase stays here. `package.blood` pins Blood
  Red to a commit.
- **Blood** is the language. Problems found here go upstream as issues.

## Status

Phase 1, the current heat, is done:

| Route | In showcase |
|---|---|
| `GET /public/counter`, `GET /event/counter` | `event#counter`: the current heat on a ballroom screen; `?names=1` or `?layout=` shows who is dancing |
| `POST /event/start_heat` | `event#start_heat`: the emcee starts a heat, and every counter follows |
| `GET /event/counter_art` | The counter's background, from Active Storage's disk service |
| `/cable`, `POST /_broadcast` | The [`turbo_cable`](https://rubygems.org/gems/turbo_cable) gem's WebSocket protocol, which showcase's pages speak |

It reads seven of showcase's tables and writes one column, `events.current_heat`. The counter
matches Rails, apart from the differences `bin/compare` ignores (see below), in all 34 databases of a
sample that Rails could still open: 666 pages. It also runs in a browser with showcase's own stylesheets and Stimulus
controllers. A heat started in Red Ballroom shows up on open counters, and so does a broadcast from
Rails.

Next:

1. The public heat list (`/public/heats`), which needs a port of the agenda: start times and
   ballroom assignments.
2. Maybe the judges' scoring data, which the scoring pages fetch as JSON.

Not planned: admin pages, login (Navigator handles it in production), PDFs, spreadsheets and uploads.

## Run it

```sh
blood build --dev showcase.main -o bin/showcase
DATABASE=~/git/showcase/db/2025-boston.sqlite3 bin/showcase   # http://localhost:3000/public/counter
```

| Variable | Default | |
|---|---|---|
| `DATABASE` | `storage/app.sqlite3` | The event's database |
| `RAILS_APP_DB` | the file name without `.sqlite3` | Names the live update stream, as in showcase |
| `RAILS_LOCALE` | `en_US` | Navigator sets it for each event |
| `SHOWCASE_HEAD` | `head.html` | The page's `<head>`; see below |
| `SHOWCASE_LOGO`, `RAILS_STORAGE` | `intertwingly.png`, `storage` | As in showcase |

Without a head file the pages are unstyled and their JavaScript doesn't run. To use showcase's own
stylesheets and Stimulus controllers, precompile its assets, move them here, and capture a head that
names them:

```sh
(cd ~/git/showcase && RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 bin/rails assets:precompile)
mkdir -p public && mv ~/git/showcase/public/assets public/
cp ~/git/showcase/public/intertwingly.png public/
bin/capture-head ~/git/showcase/db/2025-boston.sqlite3 head.html
DATABASE=~/git/showcase/db/2025-boston.sqlite3 bin/showcase
```

Move the assets out of the showcase checkout afterwards, as above: while `public/assets` is there,
Rails in development serves those copies instead of your sources.

## Compare it with Rails

`bin/compare` renders the counter page in showcase's Rails app, in-process, and in this app, for about
twenty current heats in each database it's given, and compares the two. It copies each database first.

```sh
bin/compare ~/git/showcase/db/*.sqlite3
```

It ignores whitespace, the `<head>`, counter-art URLs (Active Storage signs its own), and the order
of couples with the same back number: Rails sorts them with Ruby's `sort_by`, which isn't stable.
It checks that this app keeps back numbers in order.

## Sharing the database with Rails

`sql.sqlite.Open` switches a database to WAL. showcase keeps a rollback journal and sets it whenever
Rails connects, which fails while another process has the file open in WAL mode, so every Rails
request would fail with `database is locked`. The app switches the journal back right after opening
([blood#4261](https://github.com/anomalyco/blood/issues/4261)). With that, Rails and this app have
written the same file at the same time without errors.

## Changing Blood Red

`package.blood` names a Blood Red commit. To try local changes, point `red` and `html` at a checkout
with `.Path { path: "../blood-red/red" }` and `.Path { path: "../blood-red/html" }`. Push the change
to Blood Red, then put its commit back in `rev` and run `blood pkg lock`.

## Differences from showcase

- `start_heat` broadcasts before it returns, where Rails queues a job.
- Changes are protected by the browser's `Sec-Fetch-Site` header, not form tokens.
