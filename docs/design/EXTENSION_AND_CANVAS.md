# Design: the Chrome extension and Canvas

How Cadence runs on Canvas pages and reads a student's assignments with the login
they already have. Code: `manifest.json`, `src/content/content.js`,
`src/background/service-worker.js`, `src/lib/canvas.js`, `src/panel/core.js`
(the bridge: `ask`, `askExtension`, `syncCanvas`).

## Goal

Open Cadence on any Canvas page, read the student's own courses and assignments
**without an API token or anything for the school to set up**, and do nothing else
on the page. A script that happens to be running on the Canvas page must not be
able to feed Cadence made-up assignments or read what Cadence knows.

## The parts

| Part | Where it runs | What it does |
| --- | --- | --- |
| Content script | On Canvas pages (`https://*.instructure.com/*`, `*.canvaslms.com/*`) | Puts the launcher button on the page, mounts the panel in an iframe, and makes Canvas API calls on the panel's behalf |
| Panel | An extension page (`src/panel/panel.html`) in that iframe | The whole app |
| Service worker | Background | Reminders, toolbar button, background sync of calendars, answering the website |

The panel is an iframe on a **different origin** (the extension's), so it cannot
call Canvas with the student's session. The content script runs **on** Canvas's
origin, so its requests carry the student's cookies and CSRF token. That is why the
bridge exists.

## The bridge

```
panel (extension origin)                 content script (Canvas origin)
  canvas.listCourses()  ── chrome.tabs.sendMessage(tabId, {type:'cadence:canvas', req}) ──►
                                          checks the sender, checks req, fetch(...) with cookies
  ◄── { payload: { ok, status, data, link } } ───────────────────────────────────────────────
```

**Chrome's own messaging, not `postMessage`.** Window messages on a page can be read
and answered by any script on that page, so a made-up answer could be passed off as
Canvas's. `chrome.tabs.sendMessage` reaches only Cadence. The panel finds its tab
with `chrome.tabs.getCurrent()`; outside the extension (tests, the website) it falls
back to window messages (`EXTENSION_BRIDGE` in `core.js` says which is in use).

The content script answers only when **all** of these hold:

1. the panel has been opened on this page (it created the frame);
2. the message came from this extension (`sender.id`) and from Cadence's panel page
   (`sender.url` starts with the panel's address);
3. the request is a `GET` or `POST`, to `/api/v1/` on this same Canvas origin.
   Anything else (another site, another path, `DELETE`) is refused before it is sent.

Canvas prefixes JSON with `while(1);`; the content script strips it. Responses are
returned as `{ ok, status, data, link }`, where `link` carries pagination.

## Reading Canvas (`syncCanvas`)

Runs when the panel opens (if it has been 20 minutes), on the refresh button, and
from the command palette:

1. `listCourses()`; `fetchPlannerItems()` (the next weeks of assignments, quizzes,
   discussions); `fetchCourseAssignments()` for up to 10 courses the student takes,
   four at a time.
2. Each becomes a task (`taskFromPlannerItem`, `taskFromAssignment`). A graded quiz
   or discussion is also an assignment, so it is keyed `canvas_assignment_<id>`
   whichever way it was found; its quiz or topic id is kept as `canvasId` for its
   guide. A task saved under an older key is moved, with its progress, by `rekeyTask`.
3. New tasks are added; changed ones updated; ones the student finished in Canvas are
   marked done.
4. **Removal.** Work that is no longer in Canvas is removed only when the lists read
   were complete (`goneFromCanvas`): the planner's window with every page read, or a
   course whose whole assignment list came back. A list cut short, or a sign-in page
   instead of a list, removes nothing. The student's own work is never removed
   (`untouched`: no estimate, time, pin, or started block).
5. The saved Canvas address comes from the browser (`location.ancestorOrigins`) and
   must be an https Canvas host; links from Canvas are kept only if they lead to it.

## The service worker

- **Reminders.** One alarm per coming block (up to 20, Chrome's limit), set again on
  every save of the plan. A **snooze** has its own alarm name, so setting reminders
  again does not cancel it. A block already started says nothing.
- **Daily note.** An alarm at 3:30pm. It is set again when the browser starts if
  Chrome dropped it.
- **Background sync.** Every 20 minutes (never under 15) it reads connected
  calendars and re-plans with the same `recomputeState`, without opening any sign-in
  window.
- **The website.** `externally_connectable` lets only the Cadence site ask the
  extension for events found in email, or to delete one (`mailShare.js`).

## Permissions

| Permission | Why |
| --- | --- |
| `storage`, `alarms`, `notifications`, `identity` | Keep the plan, set reminders, show them, sign in to Google when asked |
| Hosts `https://*.instructure.com`, `*.canvaslms.com` | The launcher and the bridge (https only) |
| Hosts for Google and `api.anthropic.com` | Calendar and Gmail, and the student's own key |

Only `src/panel/panel.html` is web-accessible; the rest of `src/` cannot be fetched by
a Canvas page. The extension's storage is set to trusted contexts, so the content
script cannot read the plan. `scripts/package_extension.py` builds the zip and refuses
if the manifest and `src/config.js` disagree about the site's address.

## Intended versus actual

| Intent | Today |
| --- | --- |
| Works on any Canvas | Hosts must be `*.instructure.com` or `*.canvaslms.com`; a school on its own domain is not covered |
| A script on the page cannot influence Cadence | True for the bridge. A script can still change what the student sees on the Canvas page itself, which is outside Cadence |
| The Anthropic host permission is needed | It is kept for students who bring their own key; it may not be required, which has not been tested |

## Tests

`scripts/content_test.js` (the content script, both bridges, with hostile messages),
`scripts/bridge_test.js` (the panel's side), `scripts/canvas_sync_test.js` (the real
panel answering as Canvas), `scripts/worker_test.js` (reminders, snooze, daily note).
The bridge was also run once in the real extension against a stand-in Canvas site.
