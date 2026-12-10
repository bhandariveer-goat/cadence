# Architecture

How Cadence is put together. Read this first; the design docs in
[design/](design/) go deep on each part, and the [UI specification](ui/UI_SPEC.md)
covers what the screens do.

## What it is, in one paragraph

Cadence is a planner for high-school students. It takes what is due (from
Canvas), what is already booked (calendars, school, sleep) and what the student
chose to do outside class (practice, clubs, a job), and plans the time to do the
work. When the day changes the student says so in a sentence, and the week is
rebuilt. The same code runs as a **Chrome extension** on Canvas pages and as a
**website**.

## The shape of the system

```
 Student's browser
 ┌──────────────────────────────────────────────────────────────────────────┐
 │  Panel / website app (src/panel)   views render HTML strings             │
 │        │ reads and changes                                                │
 │        ▼                                                                  │
 │  The plan ("state", src/lib/store.js)  one JSON object, saved on device   │
 │        │ recomputeState()                                                 │
 │        ▼                                                                  │
 │  Planning pipeline (src/lib/replanner.js): estimate → rank → schedule     │
 │                                                                           │
 │  Sources: Canvas (via content script) · calendar feeds · Google · Gmail   │
 │  Extension worker (src/background): reminders, background sync            │
 └───────────────┬─────────────────────────────┬────────────────────────────┘
                 │ account sync                │ assistant questions
                 ▼                             ▼
        Supabase (Postgres + Auth)       Netlify functions (netlify/functions)
        plan copy, crew, limits          agent, canvas-feed, metric, visit
                                                │
                                                ▼
                                        An AI company (Groq, Gemini or Claude)
```

Three rules shape everything:

1. **The device is the source of truth.** The plan lives in the browser
   (`chrome.storage.local` in the extension, `localStorage` on the website). The
   account holds a synced copy so the extension and website show the same week.
2. **Planning is a pure function of the plan.** `recomputeState(state)` takes the
   saved plan and returns it with a fresh schedule. It has no UI in it, so the
   panel, the background worker and the homepage's worked example all run it.
3. **Nothing needs a build step or a dependency.** Everything is plain ES
   modules. There is no package manager; Python is used only for local tools.

## Where code runs

| Place | What runs there | Entry point |
| --- | --- | --- |
| Extension panel (an iframe on Canvas pages) | The whole app | `src/panel/panel.html` → `app.js` |
| Content script (on Canvas pages) | The launcher button, and the bridge that makes Canvas API calls for the panel | `src/content/content.js` |
| Extension service worker | Reminders, the toolbar button, background sync, answering the website | `src/background/service-worker.js` |
| The website | The same app at `/app` and `/demo`; public pages are plain HTML | `app.html`, `demo.html`, `index.html` |
| Netlify functions | The assistant (when the student has no key of their own), calendar-link fetching, anonymous counts | `netlify/functions/*.mjs` |
| Supabase | Sign-in, the plan copy, Crew, daily limits | `supabase/schema.sql` |

## The source tree

```
manifest.json                the extension's manifest
*.html, site.js, site.css    the public pages (homepage, privacy, terms, contact) and the app shells
src/
  config.js                  the one place settings live (site address, keys that are meant to be public)
  lib/                       the logic: no DOM, runs anywhere
    store.js                 the plan's shape, saving, loading, locks
    replanner.js             the planning pipeline
    scheduler.js priority.js estimator.js daymodel.js habits.js memory.js
    calendar.js              free-time model and the calendar-file (.ics) reader
    agent*.js                the assistant (see design/ASSISTANT.md)
    cloud.js sync.js         account sync and Crew
    mailEvents.js            events found in email
    sources/                 Canvas feed, Google Calendar, Gmail, the sync runner
  panel/                     the interface
    app.js core.js ui.js     shell, shared operations, shared widgets
    views/                   one file per screen
  background/ content/       the extension's worker and page script
  site/evening.js            the homepage's worked example
netlify/functions/           server code
supabase/                    database schema and checks
scripts/                     dev server, test pages, launch checks (not shipped)
docs/                        this documentation
```

## The plan ("state")

Everything a person has is one JSON object, defined by `DEFAULT_STATE` in
`src/lib/store.js` and carried by a schema number (`STATE_SCHEMA`). Its main
parts:

| Key | Holds |
| --- | --- |
| `profile`, `account` | The name, whether setup is done, and who is signed in (`mode`: none, local, cloud) |
| `tasks` | Assignments, by id: from Canvas (`canvas_assignment_<id>`), a calendar feed, or typed |
| `commitments`, `checkins` | Activities with a schedule or weekly target, and the times the student showed up |
| `school`, `sleep`, `dayOverrides` | When school runs, when the student sleeps, and one-day changes ("ninety minutes tonight") |
| `busy`, `icsSeries` | Times that are taken: imported events and the rules for repeating ones |
| `sources` | Each connected calendar: its link, last result, and the events it returned |
| `plan` | The schedule: `sessions` (blocks of work), `late`, `unplaced`, `stretchDays` |
| `settings`, `memory` | Preferences, and what Cadence has learned about this student |
| `cloud` | Sync bookkeeping for this device (never sent to the account) |

`portable()` in `src/lib/cloud.js` decides which parts go to the account. It
leaves out device-only data on purpose: calendar sources (they hold events found
in email), sign-ins, and the choice to add blocks to Google Calendar.

## One change, end to end

A student checks an assignment off:

1. A view's button carries `data-act="toggle-task"`. `app.js` turns the click into
   an action in `src/panel/views/plan.js`.
2. The action calls `persist(fn)` in `core.js`. `persist` runs `fn` on the stored
   plan under a browser-wide lock, then calls `recomputeState` (unless told not
   to), then saves.
3. `recomputeState` re-estimates, re-ranks and re-schedules, so the freed time is
   used.
4. Saving fires a change event; other open pages and the worker see it, and the
   worker re-arms reminders. A save also schedules a push to the account.
5. `render()` redraws the screen from the new plan.

## Layers of documentation

| Layer | Where |
| --- | --- |
| Overview and getting started | [README.md](../README.md) |
| Architecture (this file) | `docs/ARCHITECTURE.md` |
| Design docs, one per subsystem | [docs/design/](design/) |
| UI and interaction specification | [docs/ui/UI_SPEC.md](ui/UI_SPEC.md), visual rules in [DESIGN.md](../DESIGN.md) |
| Proposals for features not built | [docs/proposals/](proposals/) |
| Comments in code | Every file starts with a comment saying what it is for; every function has one saying what it does |
| Tests and coverage | [TESTING.md](../TESTING.md), [COVERAGE.md](../COVERAGE.md) |
| Privacy promises and the code that keeps them | [CLAIMS.md](../CLAIMS.md) |
| Launch steps | [LAUNCH.md](../LAUNCH.md), [STORE.md](../STORE.md) |
