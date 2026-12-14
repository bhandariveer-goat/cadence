# Design: calendars and other sources

How outside calendars become busy time and assignments, and how Cadence's blocks go
back to Google Calendar. Code: `src/lib/sources/` (`sources.js`, `canvasFeed.js`,
`googleCalendar.js`, `gmail.js`), `src/lib/calendar.js` (the `.ics` reader),
`netlify/functions/canvas-feed.mjs`, `src/panel/setup.js`, `views/calendars.js`.
Email is in [EMAIL_EVENTS_SPEC](../EMAIL_EVENTS_SPEC.md); Google's review in
[GOOGLE_VERIFICATION](../GOOGLE_VERIFICATION.md).

## Goal

Know when the student is busy, with no setup that needs a school's IT department,
and without one source's failure hurting another.

## Sources

Every source returns the same two shapes, which the planner understands:
busy-shaped events (`{id, title, start, end, ...}`) and task-shaped assignments.

| Source | How it is read | Notes |
| --- | --- | --- |
| Canvas (in Canvas) | The bridge ([EXTENSION_AND_CANVAS](EXTENSION_AND_CANVAS.md)) | Assignments with points, submissions, instructions |
| Canvas calendar feed | The student's private `.ics` link | Read-only; due dates and course events. Always fetched over https |
| Outlook, iCloud, Google "secret address" | An `.ics` link, the same way | |
| Google Calendar | OAuth through `chrome.identity` (extension only) | Read always; write only when the student turns it on |
| A calendar file | The student picks a `.ics` file | Kept as events plus the rules of repeating ones |
| Gmail | Read in the browser, read-only, while Cadence is open | Events found are kept on the device only |

**Links on the website** go through `/api/canvas-feed`, because a browser will not
let one site read another's files. The server function checks the address
(https only, no credentials or ports, no bare IPs, names ending in `.local` and the
like refused), resolves its DNS name and refuses private, loopback and reserved
addresses at **every redirect**, limits the answer to 5 MB, and keeps nothing. A
Google, Outlook or iCloud link holds every event the calendar ever had, so the
function reads up to 50 MB of one and passes on only what the app reads: events not
over yet, and of each only its times, title, repeats and free-or-busy (`calendarTrimmer`).
A Canvas feed is passed on whole, since past assignments still matter.

`sources.js runAll` fetches every enabled source at once; each result carries its own
error, so one failing source leaves the others' cached events on screen.
`applyResults` stores `events`, `assignments` and `readFrom` (the link a list was
read from).

## Calendar files (`calendar.js`)

`readICS(text, {horizonDays, singleHorizonDays})` returns `{events, series, notes}`.
It is hand-written because the dependencies are none. It supports:

- **Repeats in the event's own time zone** (`expandSeries`): the event's wall-clock
  time is walked date by date in its zone and converted, so a weekly class stays at
  the same wall time across daylight-saving changes and across zones. Zones come
  from Windows and display names, the file's own `VTIMEZONE` rules, fixed offsets
  and IANA names; an unknown zone is read as this device's and **named in a message**.
- `FREQ` daily/weekly/monthly/yearly, `INTERVAL`, `COUNT`, `UNTIL` (in the event's
  zone), `BYDAY`, monthly `BYSETPOS`, `EXDATE`, `RDATE`.
- **Moved occurrences** (`RECURRENCE-ID`) replace their instance; **cancelled** events
  and occurrences (`STATUS:CANCELLED`) are dropped; alarms inside an event (`VALARM`)
  are ignored; all-day events use calendar days, not 24-hour lengths.
- A repeat it cannot read is kept once, and the import message says so.

Repeating events from a **file** are kept as rules (`st.icsSeries`) and expanded again
by `refreshImported` on every plan, so they keep blocking time months after the import.

## Writing to Google Calendar

Optional, and only for assignments and activities the student opted in
(`pushToGoogle`), never for events found in email. Cadence's events carry a private
tag (`cadenceBlock`, a key, an item id, and a fingerprint of the description); **only
tagged events are ever changed or deleted**, and each is checked again before it is.

- One push at a time across every page and the worker (lock `cadence-google-push`),
  reading the stored plan inside the lock. Each Google call has a 15 second limit.
- A block the plan moved on the same day is **moved in place** (it keeps its event and
  the student's notes), paired in time order; a stale event with no match is deleted.
- A changed course name or link reaches the event; a note the student added stays
  unless Cadence's own words change.
- Changing the calendar Cadence writes to first removes its events from the old
  calendar; if that fails, it keeps writing to the old one and says so. Turning adding
  off with "remove the blocks" leaves it on if removal failed.

## Intended versus actual

| Intent | Today |
| --- | --- |
| A block moved to another day keeps its event | Deleted and added again |
| Events from before calendars were changed are cleaned up | Cadence did not record where it wrote, so events written before the fix stay on the old calendar |
| Any repeat rule | `FREQ` by the hour or minute is read once; school calendars do not use them |

## Tests

`logic_test.js` (calendar files, Canvas feeds, Google push against a stand-in Google),
`server_test.js` (the link fetcher and its address checks), `worker_test.js`
(background sync and push).
