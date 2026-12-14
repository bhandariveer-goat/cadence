# Design: anonymous usage data and the Insights page

What is counted, exactly, and how each number on the owner's Insights page is
worked out. Code: `src/lib/metrics.js` (counting and sending), `src/panel/insight.js`
(what is recorded about use), `netlify/functions/metric.mjs` (the server's door),
`supabase/schema.sql` (`record_usage`, `record_events`, `count_steps`, `insights`),
`src/panel/views/insights.js` (the page). The privacy promises are in
[PRIVACY_AND_CLAIMS](PRIVACY_AND_CLAIMS.md).

## Populations: never interchangeable

| Word | What it is | Where it comes from | Includes people who turned usage data off? |
| --- | --- | --- | --- |
| **Account** | A Supabase user: registered, unfinished, guest, or hidden | `auth.users` | Yes: accounts are counted by the sign-in service |
| **Registered account** | An email confirmed, or the 13-or-older step recorded | `auth.users`, `registrations` | Yes |
| **Unfinished sign-up** | An email typed whose code was never entered, or a first Google sign-in that never confirmed | `auth.users` | Yes |
| **Guest** | An anonymous account holding a week | `auth.users` + `planner_state` | Yes |
| **Hidden account** | An anonymous account with no week: the assistant's count for someone using only a name | `auth.users` | Yes |
| **Install** | One browser with usage data on: one random ID | `usage_events`, `ux_events` | No |
| **Visit** | One session ID of one install | `ux_events` | No |
| **Record** | One row of `ux_events` (a press, a stay, a timing) | `ux_events` | No |
| **Browser on the way in** | One browser counted once per step in 30 days, with no ID | `funnel_counts` | No (a browser with usage data off sends nothing) |

An account is not an install. One person can have several installs (a phone and a
laptop; the extension and the website; a new ID after signing out), and an install
carries no account. The two are never added together or divided by each other.

## The day

Every count is dated by **Cadence's reporting day: the calendar day in Pacific time**
(`report_day()` in the database, `reportDay()` in the browser), the same day the
assistant's daily limit uses. The browser says which day a count is for; the server
takes it only if it is today or yesterday (a count sent at 11:59pm that arrives at
12:00am is still the 11:59pm day), and otherwise uses its own.

Every range on the Insights page is the last N calendar days, today included: counts
by their day, records by when they arrived. Before December 13, 2026 the counts used
the UTC day, which starts at 4pm Pacific; those rows are kept as they were, so a day
before then can be off by one.

## Definitions

| Number | Counts | Window | Out of | Notes |
| --- | --- | --- | --- | --- |
| Active install | Installs with an `active` row for that day | One reporting day | | Sent at the first use of each day, from signing in on (not from the end of setup). A visit starting also adds it (`record_events`), so an install with a visit on a day is always active that day |
| Active today, 7 days, 30 days | Distinct installs active in the window | Last 1, 7, 30 days | | |
| Visit | A session ID with a `session:start` record | Counted on the day it started | | Starts when the app is opened, or used again after 30 minutes without a press or key |
| Visit length | The largest `session:end` value the visit sent | | Visits with a known length | `session:end` is sent with the time used so far each time the page is hidden or closed. A visit that sent none falls back to its screen stays added up; with neither it is "unknown" and left out of the median |
| Screen stay | One continuous period on a screen while the page shows | | | Ends when another screen opens or the page is hidden or closed. A sheet over a screen is its own stay (`screen:sheet`) and pauses the screen's. Time stops after a minute without input, so minutes are a floor. Stays under half a second are not recorded |
| Median stay | The middle stay's length, per screen | Range | Stays | |
| Returning install, day N | Installs active exactly N days after their first active day | | Installs whose day N is over | Installs whose day N is today or later are "too new" and left out |
| Presses | Every press of a control, by its code name | Range | | |
| Installs pressing | Distinct installs that pressed it | Range | | |
| Dead click | A press on something that is not a control | Range | | A control is a button, link, field, label, or anything with `data-act` or a button role |
| Rage click | Three presses on the same control (same code name on the same screen) within any one second | Range | | Counted once per burst. Matched by name, because a control drawn again after each press is a new element. Fast pressing of arrows and steppers counts too |
| P90 | The request time nine in ten were faster than | Range | Requests of that name | "Middle" is the median |
| Setup started | Installs with a `setup:start` step | Range | | |
| Finished here | Installs with a `setup:done` step | Range | | Setup time is measured from the first time setup was shown with this ID, across reloads |
| Arrived set up | Installs with a `setup:arrived` step (newer copies), or a finished-setup milestone with no setup steps (older records) | Range | | Someone who signed in to a week set up on another browser |
| Time to a first win | Median minutes from agreeing to the terms to each milestone | Range | Installs that went through setup here | A milestone already true when an install first counts came with the plan: it is sent as a count but not timed |
| The way in | Browsers reaching each step | Range | Browsers that saw the start screen | Once per browser per step in 30 days. A step counts the ones before it, so a step never exceeds the one above. Browsers that have had an account are not counted as new |

## What keeps the numbers honest

- `session:start` and the `active` count are linked by the database, not just by the
  browser, so "visits today" and "active today" cannot contradict each other.
- A batch that fails stays for the next send. A batch sent twice is stored once (the
  primary key is install, visit and order). When the page is hidden or closed, everything
  waiting is sent at once, each visit separately, and taken out of the queue so a page
  restored from the browser's cache does not send it again.
- A send gives up after ten seconds, so one that hangs cannot block the counts after it.
- Sent as plain text, so the extension's requests need no extra request from a closing
  page.

## What the numbers cannot tell

- How many people turned usage data off: turning it off deletes the ID and its rows.
- Installs that signed out: signing out deletes that browser's rows (a privacy promise),
  so they are in no total. Retention is measured only among installs still there.
- Who anyone is. No total can be traced to a person or a browser.

## Historical data (before December 13, 2026)

| What | Accurate from | Before then |
| --- | --- | --- |
| Days | Dec 13 | UTC days; may be off by one, not corrected |
| Visits | Dec 13 | Only visits that ended cleanly sent an end: of 18 visits recorded by Dec 12, 9 had one, and one had three. The new count (by start) does count those 18 correctly, since every visit sent its start |
| Setup | All time | Arrived set up is worked out for old records from the milestones; nothing is changed in the data |
| Time to a first win | Dec 13 | Old records include two installs that arrived set up; they are now left out by rule |
| The way in | Dec 13 | Page loads, with sign-ins mixed in: shown separately as "before Dec 13" and never added to the new counts |
