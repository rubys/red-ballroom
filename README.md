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

The routes are one service in `src/app.blood`, `Routes`. Each of its operations names its method
and path (`@red.get(path: "/scores/{judge}/heatlist")`), and `@derive(red.Routes)` writes the
route table and the dispatch. The layer `Routes.Live` answers them, and its `needs` lists the
services the actions use. A route without an answer doesn't compile. Blood can't keep a closure,
and a function pointer can't use services, so a route can't hold its handler directly; a service
and its layer are how Blood's own `@derive(http.Api)` binds them too. Red Ballroom doesn't use
`http.Api` itself, because an operation's failures must implement `http.Status` (`sql.Error`
doesn't) and come back as http's responses instead of the app's error pages.

## Status

Phase 1, the current heat, is done:

| Route | In showcase |
|---|---|
| `GET /public/counter`, `GET /event/counter` | `event#counter`: the current heat on a ballroom screen; `?names=1` or `?layout=` shows who is dancing |
| `POST /event/start_heat` | `event#start_heat`: the emcee starts a heat, and every counter follows |
| `GET /event/counter_art` | The counter's background, from Active Storage's disk service |
| `/cable`, `POST /_broadcast` | The [`turbo_cable`](https://rubygems.org/gems/turbo_cable) gem's WebSocket protocol, which showcase's pages speak |

It reads seven of showcase's tables and writes one column, `events.current_heat`. Of 743 local
copies of showcase's event databases, Rails can render 638. The counter matches Rails in all of
them: 14,432 pages, about twenty
heats in each database, with and without names. The other 105 have schemas too old for today's
Rails. It also runs in a browser with showcase's own stylesheets and Stimulus
controllers. A heat started in Red Ballroom shows up on open counters, and so does a broadcast from
Rails.

Phase 2, the public heat list, is done too:

| Route | In showcase |
|---|---|
| `GET /public/heats` | `heats#mobile`: every heat with who dances in it and in which ballroom, its start time, and a search box |

It ports showcase's `generate_agenda`:
- heats grouped into agenda categories, with extensions, splits, combined open and closed
  categories, multi-dance children, solos and formations;
- start times, with the free-text days, times and dates showcase reads with the Chronic gem
  (`bin/time-oracle` checks all 470 category times and 410 event dates in the databases against
  showcase);
- ballroom assignment: one ballroom, two (students' heats in B), and rotating ballrooms, where each
  dancer gets a home room per block of heats and couples judged against one another stay together.

Of the 558 events with scheduled heats, Rails can render 470, and the heat list matches it exactly
in all of them (single, two and rotating ballrooms: 420, 11 and 39 events).

Ballroom assignment sorts people by weight and partners by how often they dance together, and ties
are common. Ruby's `sort_by` keeps tied elements in order on Linux, where showcase runs, but not on
macOS, where 16 of the 39 rotating-ballroom events would get other rooms. `bin/rails-pages`
therefore makes `sort_by` stable, as production's is.

Phase 3, the judges' scoring app, works end to end:

| Route | In showcase |
|---|---|
| `GET /scores/:judge/heats[/:heat]` | `scores#spa`: the judges' app, which draws itself from the JSON below |
| `GET /templates/scoring.js` | `templates#scoring`: the scoring views, which Rails converts from ERB; `bin/capture-head` saves a copy |
| `GET /scores/:judge/heats/data` | `scores#heats_data`: every heat in the order this judge sees it, with everyone and everything they refer to |
| `GET /scores/:judge/version/:heat` | `scores#version_check`: whether the app's copy is stale |
| `POST /scores/:judge/post`, `POST /scores/:judge/post-feedback` | `scores#post`, `scores#post_feedback`: marks, comments and feedback, as they're given |
| `POST /scores/:judge/batch` | `scores#batch_scores`: what the app queued while offline |

`bin/compare-json` compares the two reads for every judge in every database: of 639 databases Rails
can answer for, all match (the run found three differences, all now fixed). `bin/compare-writes`
posts sequences of scores to Rails and to this app, each on its own copy, and compares the responses
and the scores tables. All 50 events in a sample match, 1,416 requests including category scoring
and four-part solo marks.

Every write to `scores` goes through `src/score.blood`. `create_score`, `save_score` and
`destroy_score` run showcase's `Score` callbacks, `after_save` and `before_destroy`, which tell
the live-scores pages when a score that holds anything changes. Their `needs { red.Cable }` shows
up in the signature of every handler that writes a score, so no handler has to remember to
broadcast. Inside a transaction, Blood Red's `red.Cable.Held` keeps the broadcasts until it
commits and drops them on a rollback, as Rails does by queueing them. Traits can't declare
`needs`, and a block can't take services from where it's called
([blood#2557](https://github.com/anomalyco/blood/issues/2557)), so the callbacks are named
functions that the write functions call. A test (`only score.blood writes the scores table`)
fails if any other source file inserts, updates or deletes scores: SQL is text, so the compiler
can't see which table a statement writes, and a service only score.blood could provide wouldn't
stop a raw `sql.exec`. `bin/compare-writes` and `bin/compare-offline` check
each request's broadcasts (stream, action and target, in order) against what Rails asked
turbo_cable to send. Only the native run checks them: through the WebAssembly, the broadcasts go
out when the changes are uploaded.

In a browser (headless Chrome), a judge enters a mark online, then another offline. The second
waits in the app, which says "Offline - score queued", until the connection returns and it is
uploaded. Rails and this app behave the same, step for step.

The judges' online pages, which don't need the app's JavaScript, are done too:

| Route | In showcase |
|---|---|
| `GET /scores/:judge/heatlist` | `scores#heatlist`: the heats a judge scores, with links to each, grey once scored or not this judge's, red where couples aren't assigned |
| `POST /scores/:judge/sort` | `scores#sort`: the judge's sort order, back number or level |
| `POST /people/:id/show_assignments` | `people#show_assignments`: whether the judge's own couples come first, alone or in sort order |
| `GET /scores/:judge/heat/:heat` | `scores#heat`: one heat's couples, by ballroom, with the judge's marks as radio buttons or checkboxes, feedback grids, comments, assignments and links to the previous and next heats |
| `GET /scores/:judge/heat/:heat/:slot` | the same for one dance of a multi-dance heat, including semi-finals that call couples back and finals ranked by dragging |
| `POST /scores/:judge/update-rank` | `scores#update_rank`: a couple dragged to a new rank in a final; the redrawn ranks come back as a Turbo Stream |

`bin/compare-pages` compares the heat list for every judge in every database, plain and in the
emcee, recordings and cards styles. Of 766 databases, Rails can render 642, and all of them match:
5,928 pages (the run found two differences, both now fixed). `bin/compare-settings` posts the two
settings as the forms send them, for a judge, a person without a judges row and one who doesn't
exist, and compares the redirects and the judges tables: all 50 events in a sample match, 784
requests. In a browser the radio buttons submit themselves through Turbo, as in showcase.

The heat page in the table style covers category scoring, multi-dance slots and semi-finals,
and judge assignments with each couple's back number coloured. Comparing it found three bugs in
showcase, since fixed there (showcase 2f463af7): a fractional solo heat broke every heat page for a
judge who reviews only even or odd solos; a solo such a judge doesn't review, opened directly, had
no place in the navigation; and with category scoring the feedback grids didn't show the student's
marks. This app matches the fixed behaviour.

The heat page also draws solos (dancers and formations, comments, a score out of 100 or in four
parts), the cards style (a column per mark to drag couples into), the emcee's view (couples on the
floor, the dance's song, a Start Heat button), and finals: the couples called back from the
semi-final, by the most callbacks, and each split of a packed heat on its own. Opening a final
gives every couple the judge hasn't ranked a rank that is left, at random, and keeps it, as Rails
does. Comparing pages, both deal those ranks in heat order instead (`RED_BALLROOM_COMPARE`, and
`Array#shuffle` returning the array in `bin/rails-json` and `bin/rails-post`). Under category
scoring the cards style failed in showcase, whose `dom_id` couldn't name the stand-in for a student;
since showcase 3dfdf17b each student has a card, which this app matches.

The last full runs found no differences. `bin/compare-pages`, heat lists plus heat pages for up to
three judges (the first and last heats, a random dozen, fractional and multi-dance heats with each
slot, a heat past the end, the cards and emcee styles for one judge, and every slot of every
multi-dance with semi-finals): 706 databases, 39,111 responses, none of them 501. Rails refuses the
other 51 because they predate columns in showcase's schema. `bin/compare-json` over the same 706
matches, 5,118 responses, and `bin/compare-writes`, now with ranks dragged in a final, matches in
all 446 events with judges and heats, 11,768 requests. `bin/compare-finals` has every judge open
every final slot in the 17 events with multi-dance semi-finals, keeping the ranks both apps write:
2,354 pages and about 10,600 scores written or removed, all alike. In a browser, a mark clicked on a
heat page is saved and `>>` goes to the next heat.

Not yet: the heat list's QR code, which needs a QR encoder, and the warning showcase gives old
browsers (status 426).

`bin/survey` counts which features each database uses.

Not planned: admin pages, login (Navigator handles it in production), PDFs, spreadsheets and uploads.

## In the browser, with or without a network

Step 4 asks whether the same code can serve the judges online and offline. It can: the whole app
(routes, queries and views) compiles to WebAssembly unchanged and runs in a service worker, so a
judge's pages are drawn in the browser whether or not there's a network.

The first version, on the `offline` branch, copied the event's whole database into the browser as
bytes and queued each change for the server. It matched Rails across every comparison, but it needs
an addition to Blood ([blood#5372](https://github.com/anomalyco/blood/issues/5372)), it gives every
judge every table (invoices included), and replaying a queue is only safe if every request can be
sent twice. This branch keeps the app and the worker and changes what moves between them.

**The design.**

- **Down: the tables judging needs, as JSON.** `GET /offline/{judge}/data` returns the schema and
  the rows of those tables, ids included, and nothing else: no payments, packages, questions or
  answers. Within those tables only the columns the judges' pages read are sent, by a list of
  them (`offline_columns`; showcase's `OfflineController::COLUMNS` is the same list). Contact
  details, prices, packages, invoices and seating stay on the server, and so does any column added
  later until it's listed. The worker opens an empty `sql.sqlite.Memory` database, runs the
  schema, and inserts the rows. Nothing in it needs more than the Blood release.
- **Local state: the server's JSON plus the judge's changes.** IndexedDB keeps the JSON as it came
  and, after any request that changed something, the judge's changes: every score of theirs that
  differs from the JSON, as its final values, and every one they cleared. A cold start (the browser
  stops an idle worker after about 30 seconds) loads the JSON and applies the changes again. There
  is no queue and nothing to replay.
- **Up: the changes, not the requests.** On reconnecting, the worker posts its changes to
  `POST /offline/{judge}/changes`. A score that came from the server is named by its id; a new one
  by judge, heat, slot and student, matching the first such score as Rails does (16 of 757
  databases have duplicates). Cleared scores are deleted first, so a score the judge cleared and
  then gave again isn't matched to the cleared one and lost with it. Values are set, not toggled,
  so posting the same changes twice is harmless. Scores the judge didn't touch are left alone, so staff corrections and judge
  assignments made on the server survive. Each change carries the `updated_at` the judge started
  from, and the server reports the scores someone else changed in the meantime to something other
  than the judge's values. Then the worker downloads fresh JSON and applies whatever the judge
  changed while that was happening.
- **Uploads are checked whole before anything is written.** The judge must be a person; every
  score names all of its seven values, each an integer or a string as its column is, or null; a
  category score names its student. Otherwise the answer is 422 with the reason, and nothing
  changes. Each score saved or deleted goes through the score's callbacks, so the live-scores
  pages hear of each one that holds a value, as Rails does with `save!` and `destroy!`.
- **One format, both ways.** The changes the worker keeps are the changes it posts, and the same
  Blood function applies them: in the worker after a cold start, on the server after an upload.
- **The judge's own settings ride along.** The heat list's sort order and assignment display are
  columns of the judge's row, and go up the same way. Starting a heat is the emcee's, and still
  goes to the server.

The pieces:

- `worker/worker.blood`: `rb_open` loads the JSON, `rb_request` answers a request with `http.call`
  (no socket), `rb_changes` hands back the judge's changes and `rb_apply` applies them.
- `worker/js/red-ballroom.mjs` wraps those exports; `worker/js/sw.js` is the service worker.
- `src/offline.blood`: `GET /offline/{judge}` installs the worker and opens the heat list;
  `GET /offline/config`, `GET /offline/{judge}/data` and `POST /offline/{judge}/changes` are what
  the worker talks to.
- Showcase has the same two routes, in `app/controllers/offline_controller.rb`, with tests.
  `bin/compare-offline` (driving Rails through `bin/rails-offline`) compares them with this app's:
  the download as JSON; the same changes posted twice and then with keys they don't need; 17
  uploads that must be refused, each for a different reason; and the scores and judges tables
  afterwards, row by row.

```sh
worker/build                     # builds the WebAssembly and copies it, with the JS, into public/
blood build --dev showcase.main -o bin/showcase
DATABASE=~/git/showcase/db/2025-boston-april.sqlite3 bin/showcase   # then open /offline/<judge id>
```

**Status.** Working, and matching Rails. `worker/bin/showcase-wasm` answers from the WebAssembly
build, loaded from the native server's JSON, and posts the changes back after each request, so
every comparison against Rails also exercises the download, the changes and the upload. Over the
547 active events (the showcases in showcase's `db/index.sqlite3`; the other database files are
copies and leftovers):

| Comparison, through the WebAssembly | Databases matched | Compared |
|---|---|---|
| `compare-pages` | 547 of 547 | 35,716 responses |
| `compare-json` | 547 of 547 | 4,404 responses |
| `compare-writes` | 62 of 62 (events from October 2026 on) | 1,546 requests |
| `compare-finals` | 17 of 17 (every database file) | 2,354 pages, 10,648 scores written or removed |

`bin/compare-offline`, native against Rails, over the active events with a judge to upload as: 429 of 429 matched, with 429 downloads and
8,580 uploads compared.

`src/offline_tests.blood` checks what no comparison can, on generated scores: a judge's copy holds
what was sent and nothing withheld; with nobody else writing, an upload leaves the server holding
exactly the judge's work; applying an upload twice is applying it once; and whatever others change
meanwhile, the judge's scores land and a fresh copy has nothing to send. Blood's own property tests
run on its VM, which can't reach SQLite, so these loop over seeds with `std.tape.fresh`. Seed 7
found the lost score above, in showcase as well, which the comparisons had matched: the scripted
uploads never cleared a score and gave it again. A headless Chrome
test installs the worker, scores with the server stopped, stops the service worker, finds the
scores still there after a reload, and sees them on the server once it's back.

The largest event (22,189 rows, 45 indexes) downloads as 2.26 MB of JSON and loads into the
worker in 335 to 430 ms; without its indexes, 242 ms.

One difference is expected. A score that exists in the browser only between two uploads (made
and removed again, as one batch request can do) uses up an id there and in Rails, but the
upload, being final values, never mentions it. So the next new score can get an id one lower than
Rails would give it. Every score that exists has the same id in the browser and on the server.
Over every database, this showed up only in showcase's development database.

**Not done.** No live updates in the browser while offline. The JSON is every judge's view of the
event, not yet one judge's. Copying the database as bytes would make a cold start faster; once
blood#5372 lands, that is worth measuring against this.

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
| `RAILS_RELATIVE_URL_ROOT`, `RAILS_APP_SCOPE` | none | The path the event's pages are under, which the judges' app is told |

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

`bin/compare` renders pages in showcase's Rails app, in-process, and in this app, and compares
them: the counter for several current heats in each database it's given, with and without names,
and the heat list, plain and with a search. It copies each database first.

```sh
bin/compare ~/git/showcase/db/*.sqlite3
```

Each Rails request is rolled back, since showing a final creates scores. A copy that lacks a table
or column of showcase's `db/schema.rb` is refused, as showcase would migrate it first, and one that
lacks only an index gets it, since `index_heats_on_number` changes the order SQLite returns rows in
(`bin/schema-check.rb`).

It ignores whitespace, the `<head>`, and counter-art URLs, which Active Storage signs. Everything
else must match, including the order of heats that tie on back number: showcase sorts those by id,
as this app does. (Ruby's `sort_by` alone keeps ties in order on Linux but not on macOS, so showcase
now breaks ties explicitly.)

## Speed

On an M-series Mac, `wrk -t2 -c10` on `/public/counter?names=1` for the largest event (5,692 heats),
with a release build here and Rails in production mode (Puma with 5 threads, as deployed), each on
its own copy of the database:

| | Requests/s | Median | 99th percentile | Memory |
|---|---|---|---|---|
| Rails | 346 | 28.3 ms | 46.6 ms | 110 MB |
| Red Ballroom | about 1,800 | 5.0 ms | 12.5 ms | 8 MB |

That's about five times as fast. The page's queries take about 0.4 ms of each request here, against
over 1 ms before showcase indexed `heats.number`, which it did for this. Before the index, Red Ballroom
served 871 requests a second and Rails 299. Averaged over 1,000 runs:

| | Before the index | With it | C SQLite, before |
|---|---|---|---|
| Who's on the floor, a join filtered on `heats.number` | 625 µs | 71 µs | 142 µs |
| `max(updated_at)` over heats | 329 µs | 329 µs | 170 µs |

bsqlite, Blood's SQLite, scans about as fast as C SQLite: reading one column from every heat takes
203 µs, against 205. Without an index the join was slow because bsqlite reads every column the query
selects from `heats` for all 5,692 rows before it applies `number = 12`
([blood#4440](https://github.com/anomalyco/blood/issues/4440)). Most of what's left is the
`max(updated_at)` scan, which the counter uses to tell whether its heat is stale.

An event with no heats serves 12,356 requests a second. Leaving the file in WAL mode adds only 6%.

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
- Full URLs, in the heat list's QR code title and its redirects, always say `http://`; Rails uses
  the request's scheme.
- Event dates are free text, read as Ruby's `Date._parse` reads them (`src/ruby_date.blood`;
  `bin/date-oracle` checks every date in the databases against Active Record). One differs:
  `15 & 16 June 2024`, where Ruby also finds an hour, 15. It only decides which scores were made
  before the event.
- Couples who tie on back number keep their order on the heat page. Ruby's `sort_by` does that for
  up to 16 couples; past 16 its order is its quicksort's.
- The emcee's song links to `/songs/:id/file`, which this app doesn't serve yet; Rails signs a
  link to the file in Active Storage. `bin/compare-pages` compares only that there is a link.
- A rank dragged from a heat that doesn't exist answers 501; Rails would rank the unscheduled
  heats (number 0) as a final.
- The heat page's CSRF meta tags are there for showcase's scripts, which read them; the token is
  empty, since changes are checked by `Sec-Fetch-Site`.
