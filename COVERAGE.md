# Code coverage

Measured 2026-12-07 with `python3 scripts/coverage.py`.

**Line coverage: 78.9%** (13,212 of 16,745 lines of JavaScript).

In the 71 files the tests reach: 78.9%. 0 of 71 files are not reached by any test.

## Test runs

| Test page | Result |
| --- | --- |
| `scripts/reader_test.html` | PASS reader |
| `scripts/logic_test.html` | PASS 148 |
| `scripts/planner_test.html` | PASS 39 |
| `scripts/assistant_test.html` | PASS 57 |
| `scripts/mail_events_test.html` | PASS 97 |
| `scripts/mail_core_test.html` | PASS 14 |
| `scripts/sync_test.html` | PASS 31 |
| `scripts/canvas_sync_test.html` | PASS 2 |
| `scripts/bridge_test.html` | PASS 3 |
| `scripts/mail_bridge_test.html` | PASS 11 |
| `scripts/metrics_test.html` | PASS 35 |
| `scripts/server_test.html` | PASS 173 |
| `scripts/worker_test.html` | PASS 33 |
| `scripts/content_test.html` | PASS 29 |
| `scripts/e2e_test.html` | PASS 9 |
| `scripts/flows_test.html` | PASS 38 |

## By file

| File | Lines covered | Coverage |
| --- | --- | --- |
| `netlify/functions/metric.mjs` | 77 of 77 | 100.0% |
| `netlify/functions/visit.mjs` | 37 of 37 | 100.0% |
| `src/content/content.js` | 112 of 112 | 100.0% |
| `src/lib/clock.js` | 48 of 48 | 100.0% |
| `src/lib/daymodel.js` | 94 of 94 | 100.0% |
| `src/lib/mailShare.js` | 59 of 59 | 100.0% |
| `src/lib/metrics.js` | 175 of 175 | 100.0% |
| `src/lib/policy.js` | 7 of 7 | 100.0% |
| `src/lib/providers.js` | 11 of 11 | 100.0% |
| `src/lib/sources/canvasFeed.js` | 85 of 85 | 100.0% |
| `src/panel/mock.js` | 280 of 280 | 100.0% |
| `src/panel/shell.js` | 44 of 44 | 100.0% |
| `src/lib/calendar.js` | 496 of 497 | 99.8% |
| `src/panel/views/parts.js` | 104 of 105 | 99.0% |
| `src/lib/priority.js` | 79 of 80 | 98.8% |
| `src/lib/parse.js` | 154 of 156 | 98.7% |
| `src/lib/estimator.js` | 147 of 149 | 98.7% |
| `src/lib/agentspec.js` | 244 of 248 | 98.4% |
| `src/lib/mailEvents.js` | 802 of 817 | 98.2% |
| `netlify/functions/canvas-feed.mjs` | 152 of 157 | 96.8% |
| `src/site/evening.js` | 391 of 404 | 96.8% |
| `src/panel/app.js` | 296 of 307 | 96.4% |
| `src/lib/replanner.js` | 154 of 160 | 96.2% |
| `src/background/service-worker.js` | 171 of 178 | 96.1% |
| `src/lib/sources/sources.js` | 168 of 175 | 96.0% |
| `src/panel/theme.js` | 45 of 47 | 95.7% |
| `src/lib/habits.js` | 263 of 277 | 94.9% |
| `src/panel/mailbridge.js` | 71 of 75 | 94.7% |
| `src/lib/sources/googleCalendar.js` | 286 of 303 | 94.4% |
| `src/lib/store.js` | 167 of 178 | 93.8% |
| `src/lib/gemini.js` | 80 of 86 | 93.0% |
| `src/lib/scheduler.js` | 388 of 419 | 92.6% |
| `src/panel/views/week.js` | 135 of 151 | 89.4% |
| `src/lib/util.js` | 85 of 96 | 88.5% |
| `src/panel/views/calendar.js` | 84 of 95 | 88.4% |
| `src/panel/ui.js` | 266 of 303 | 87.8% |
| `src/panel/core.js` | 806 of 921 | 87.5% |
| `src/lib/guide.js` | 301 of 353 | 85.3% |
| `src/panel/views/onboarding.js` | 112 of 134 | 83.6% |
| `src/panel/insight.js` | 182 of 221 | 82.4% |
| `src/panel/views/today.js` | 239 of 295 | 81.0% |
| `src/panel/views/guide.js` | 139 of 174 | 79.9% |
| `src/lib/chats.js` | 55 of 69 | 79.7% |
| `src/lib/cloud.js` | 224 of 283 | 79.2% |
| `netlify/functions/agent.mjs` | 231 of 292 | 79.1% |
| `src/panel/tour.js` | 181 of 231 | 78.4% |
| `src/panel/views/commitments.js` | 222 of 284 | 78.2% |
| `src/lib/sync.js` | 182 of 239 | 76.2% |
| `src/lib/agentllm.js` | 354 of 467 | 75.8% |
| `src/lib/agentops.js` | 394 of 522 | 75.5% |
| `src/lib/agent.js` | 588 of 784 | 75.0% |
| `src/panel/views/plan.js` | 280 of 382 | 73.3% |
| `src/lib/outline.js` | 90 of 123 | 73.2% |
| `src/lib/ai.js` | 140 of 204 | 68.6% |
| `src/lib/canvas.js` | 162 of 237 | 68.4% |
| `src/lib/groq.js` | 49 of 73 | 67.1% |
| `src/panel/views/palette.js` | 95 of 143 | 66.4% |
| `src/panel/views/activities.js` | 105 of 160 | 65.6% |
| `src/panel/views/signin.js` | 213 of 327 | 65.1% |
| `src/lib/sources/gmail.js` | 207 of 321 | 64.5% |
| `src/panel/autoplay.js` | 147 of 240 | 61.2% |
| `src/lib/memory.js` | 126 of 212 | 59.4% |
| `src/panel/views/memory.js` | 77 of 132 | 58.3% |
| `src/panel/views/crew.js` | 264 of 463 | 57.0% |
| `src/panel/views/account.js` | 197 of 407 | 48.4% |
| `src/panel/views/agent.js` | 210 of 437 | 48.1% |
| `src/panel/setup.js` | 126 of 276 | 45.7% |
| `src/panel/views/calendars.js` | 194 of 489 | 39.7% |
| `src/panel/views/mail.js` | 11 of 42 | 26.2% |
| `src/panel/views/insights.js` | 38 of 174 | 21.8% |
| `src/panel/views/create.js` | 14 of 142 | 9.9% |

## What is counted

Blank lines and comment lines are not counted. A line is covered if any part of it ran. Python scripts, HTML, CSS and SQL are not measured. `src/config.js` is left out (settings only).
