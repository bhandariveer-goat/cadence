# Testing

How Cadence is tested, what the tests found, and what is still not covered.
Written 2026-12-03, updated 2026-12-13 with unit tests for the
remaining modules, and 2026-12-07 after an engineering audit of the whole
codebase.

## Running the tests

```bash
python3 scripts/coverage.py --check
```

This runs every test page in headless Chrome and stops with an error if any
test fails. It needs only Chrome and Python.
`python3 scripts/coverage.py` does the same and also rewrites
[COVERAGE.md](COVERAGE.md). `python3 scripts/coverage.py logic` runs only the
pages whose names contain "logic".

The same check runs before every commit once the hook is installed:

```bash
cp scripts/pre-commit .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
```

## What is tested

| Test page | Size | What it covers | Tests |
| --- | --- | --- | --- |
| `reader_test.html` | Subsystem | The assistant's offline sentence reader on a real week | 52 cases |
| `logic_test.html` | Unit and subsystem | Dates in sentences, date helpers, free time, calendar files (repeats, time zones, moved and cancelled occurrences), Canvas feeds and Canvas tasks, estimates, outlines, writing the plan to Google Calendar (one push at a time, moved blocks, a changed calendar) | 148 |
| `planner_test.html` | Unit, subsystem and property-based | The planner: evenings that run past midnight or across a daylight-saving change, blocks started early or finished late, imported calendars, broken saved values, and 300 random weeks checked against nine rules every plan must keep | 39 |
| `assistant_test.html` | Unit and subsystem | The assistant's changes: what the model sends is checked before anything changes, and the result is checked again on the real plan | 57 |
| `mail_events_test.html` | Unit | Finding events in email: replies, forwards, cancellations, changes and time zones | 97 |
| `mail_core_test.html` | Unit | Email reading core | 14 |
| `sync_test.html` | Subsystem | Saving on this device and to the account (several open pages, a lost answer, sign-in links, signing out in another tab, error wording), Canvas tasks saved under an old key, and Crew requests and club goals | 31 |
| `accounts_test.html` | Subsystem | Guests, a guest becoming an account (same ID), an existing email, keep both, an answer lost after it worked, signing out (set aside), deleting (the word, a recent sign-in, a lost answer), a school web filter, Google (stand-in Supabase: `scripts/fake_supabase.js`) | 23 |
| `units_test.html` | Unit | What to do first, saved chats, the Groq translation, what Cadence remembers, and assignment guides | 36 |
| `views_test.html` | Unit and subsystem | Each screen module drawn from a fixed plan, and the buttons that decide something (deleting, the save card, the tour, calendar setup); `app.js` in a frame | 43 |
| `canvas_sync_test.html` | End to end | The real panel in a frame, with this page standing in for a Canvas page: work deleted or dismissed in Canvas, and a page that says it is another site | 2 |
| `bridge_test.html` | Unit | How the panel asks Canvas for things inside the extension: only over Chrome's own tab messaging, never by window messages | 3 |
| `mail_bridge_test.html` | Subsystem | Email between the extension and the website | 11 |
| `metrics_test.html` | Subsystem | Anonymous usage counts, browser and server: Pacific days, visits, sending on the way out, the way in once per browser, arriving set up | 40 |
| `server_test.html` | Subsystem | The calendar link fetcher (including what a name resolves to), the visit counter and the assistant's server | 173 |
| `worker_test.html` | Subsystem | The extension's background worker: reminders and snoozes, the daily note, the toolbar button, background sync, answering the website | 33 |
| `content_test.html` | Subsystem | The script on Canvas pages: the launcher, the panel frame, and the bridge that makes Canvas requests with the student's login, by window messages and by Chrome's own messaging | 29 |
| `e2e_test.html` | End to end | The real demo app and homepage, clicked through, with markup typed into every field | 9 |
| `flows_test.html` | End to end | The main flows with their results checked (an activity added, renamed, checked in on and removed; an assignment typed, finished and reopened; the calendar, assistant, palette and theme; starting and finishing a work block), a crawler that presses every button and answers every sheet on every screen, and a new student: the three ways in, Continue as Guest, setup with its Canvas screen, the save-your-progress card, the guest making an account, signing out and back in, a Canvas link, a Crew club, the Sunday card, and deleting the account step by step | 46 |

In all, 834 tests and 52 reader cases. Every module under `src` and
`netlify/functions` is run by at least one of these pages. Line coverage is 82.2% (see
[COVERAGE.md](COVERAGE.md)).

Each page mixes three kinds of test:

- **Black-box**: what a function promises, checked from the outside. For
  example, "tomorrow by 3" is 3pm tomorrow, and a weekly class repeats on its
  days.
- **White-box**: the edges of each branch, found by reading the code. For
  example, a gap exactly as long as the shortest study session, a window that
  crosses midnight, and a day with a daylight-saving change.
- **Adversarial**: what someone trying to break Cadence would send. For
  example:
  - addresses that point the server at itself (`localhost.`, `0x7f000001`,
    `169.254.169.254`)
  - forged sessions and oversized or endless answers
  - requests over the day's limit
  - a model's error text with account details in it
  - markup typed into every field of the app

The two extension files run only inside Chrome's extension system, so their
tests give them a stand-in for the parts of it they use (alarms, tabs,
notifications, storage, messages) and fire its events the way Chrome would.

The server tests stub the network, so nothing leaves the computer. The
end-to-end tests use the real app with no stubs and leave its saved data as
they found it.

## One example of each kind of test

| Kind | Test (its name as it prints) | File | Why it is that kind |
| --- | --- | --- | --- |
| Black-box | "a weekly class repeats on its days until the horizon" | `scripts/logic_test.js` | A calendar file goes in and dates come out; nothing about the code inside is used |
| White-box | "a gap shorter than the shortest session is dropped" | `scripts/logic_test.js` | Written from reading `freeSlots`, to reach the branch that throws a short gap away |
| Adversarial | "markup in assignments, courses, activities, events and the name is shown as text on every tab" | `scripts/e2e_test.js` | Puts hostile HTML in every field and checks that none of it becomes part of the page |
| Unit | "minutes read as a person would say them" | `scripts/logic_test.js` | One function, `fmtMinutes`, on its own |
| Subsystem | "one reminder for each coming block, five minutes before it starts" | `scripts/worker_test.js` | The whole background worker, with only Chrome stood in for |
| Integration | "Regression: work deleted or dismissed in Canvas leaves the plan, and work the student touched stays" | `scripts/canvas_sync_test.js` | The real panel in a frame: its Canvas client, sync, saved plan and planner working together, with only Canvas stood in for |

## Bugs the tests found, now fixed

Each one has a test named "Regression: ..." that failed before the fix and
passes now.

| Where | Bug | Effect on a student |
| --- | --- | --- |
| `src/lib/memory.js` | A note starting with the word "note" lost it ("note cards help me study" was kept as "cards help me study") | The assistant was told something the student did not say |
| `netlify/functions/canvas-feed.mjs` | A calendar link to `localhost.` (with a trailing dot) got past the address check, including through a redirect | The server could be pointed at its own machine |
| `netlify/functions/canvas-feed.mjs` | A calendar answer with no stated size was read fully into memory before its size was checked | An endless answer could crash the function |
| `netlify/functions/agent.mjs` | The Claude path had no time limit, unlike Gemini and Groq | A slow answer showed the host's error page, and the question was not given back |
| `src/lib/sources/googleCalendar.js` | Extra copies of a block, left by a sync that stopped part-way, were never deleted | Duplicate study blocks stayed on the calendar |
| `src/lib/sources/googleCalendar.js` | Only Google's filter kept the student's own events out of a sync's deletes | Defense in depth: each event's Cadence tag is now checked before it is changed or deleted |
| `src/lib/calendar.js` | Monthly and yearly repeats were read as happening once | A monthly club meeting or a birthday showed only the first time |
| `src/lib/calendar.js` | `COUNT`, `INTERVAL` and `EXDATE` in repeating events were ignored | An every-other-week class showed every week, and cancelled classes still blocked time |
| `src/lib/calendar.js` | The last day of a repeating event (`UNTIL`) was left out | The final class was missing |
| `src/lib/calendar.js` | An event with no end time, or a `DURATION` instead of one, was dropped | Missing busy time |
| `src/lib/calendar.js` | Times in a named time zone were read as this device's time | Events from a calendar in another time zone were hours off |
| `src/lib/calendar.js` | `\;` and `\\` in event names were not undone | Titles showed stray backslashes |
| `src/lib/parse.js` | Words that start like a month ("novel 2", "decide 3") were read as dates | "Read novel 2 chapters" got a November 2 due date |
| `src/lib/parse.js` | Impossible dates (2/30, 13/5, 45/50) rolled into real ones | "Scored 45/50" got a due date in 2029 |
| `src/lib/parse.js` | An impossible time ("at 25") moved the due date to the next day | Wrong due date |
| `src/lib/parse.js` | "An hour and a half" and "120 minutes" were not read | Missing or wrong time estimate |
| `src/lib/estimator.js` | Points that were not a number made the estimate NaN | A broken time estimate |
| `src/background/service-worker.js` | The toolbar button took any page whose address mentioned instructure.com for Canvas | It sent Cadence's open message to a tab on another site (harmless, since Cadence is not on that page, but wrong) |
| `src/lib/outline.js` | A cut line could be one character over its limit, and a step sent as an object showed as "[object Object]" | Off-by-one, and a broken outline line |

The engineering audit of 2026-12-06 added about 140 more "Regression" tests
across planning, calendar files, the assistant, saving and sync, the
extension, Canvas, Crew, email events and Google Calendar.

## Checking that the tests can fail

A test that cannot fail proves nothing. Every "Regression" test failed before
its fix. For the audit's fixes this was checked by undoing each fix in turn
(or swapping in the file from before it) and running the tests again: the
named test failed every time. For the Canvas bridge's most important check, the test was also run
with the check deleted from the code: the test then failed, because a frame
sent to another site made a Canvas request as the student. With the check
back, it passes.

The screen crawler was checked the same way: a planted error in one button
(the calendar's refresh) made two crawler tests fail, each naming the path of
clicks that reached it ("calendar > open-calendars > refresh-sources").

## Not covered yet

- Screens and paths that need a real outside service: signing in to Google
  and Gmail, the real Canvas API (a stand-in answers for it in
  `canvas_sync_test.html`), the owner's Insights page, and the assistant's
  answers from a real AI model. See [COVERAGE.md](COVERAGE.md) for each file.
- The extension inside Chrome's real extension system; its tests use
  stand-ins for Chrome's APIs. The Canvas bridge was also checked once by
  hand in the real extension (Chrome for Testing, a stand-in Canvas site).
- Database rules run only against a real Postgres. They were checked there
  in blocks that undo themselves, not by these pages.
- Repeating events by the hour or minute are read as happening once. School
  calendars do not use them.
- By design, a Canvas link is accepted on any named host, because every school
  runs Canvas at its own address. What the name resolves to is checked on
  Netlify before each request; the tests use a stand-in for that lookup.
- Testing with real students, the lecture's third lesson from Therac-25, is
  not something code can do.
