# Code coverage

Measured 2026-12-13 with `python3 scripts/coverage.py`.

**Line coverage: 82.2%** (14,683 of 17,863 lines of JavaScript).

In the 76 files the tests reach: 82.2%. 0 of 76 files are not reached by any test.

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
| `scripts/accounts_test.html` | PASS 23 |
| `scripts/canvas_sync_test.html` | PASS 2 |
| `scripts/bridge_test.html` | PASS 3 |
| `scripts/mail_bridge_test.html` | PASS 11 |
| `scripts/units_test.html` | PASS 36 |
| `scripts/views_test.html` | PASS 43 |
| `scripts/metrics_test.html` | PASS 40 |
| `scripts/server_test.html` | PASS 173 |
| `scripts/worker_test.html` | PASS 33 |
| `scripts/content_test.html` | PASS 29 |
| `scripts/e2e_test.html` | PASS 9 |
| `scripts/flows_test.html` | PASS 46 |

## By file

| File | Lines covered | Coverage |
| --- | --- | --- |
| `netlify/functions/metric.mjs` | 79 of 79 | 100.0% |
| `netlify/functions/visit.mjs` | 37 of 37 | 100.0% |
| `src/content/content.js` | 112 of 112 | 100.0% |
| `src/lib/aside.js` | 49 of 49 | 100.0% |
| `src/lib/clock.js` | 48 of 48 | 100.0% |
| `src/lib/daymodel.js` | 94 of 94 | 100.0% |
| `src/lib/groq.js` | 73 of 73 | 100.0% |
| `src/lib/mailShare.js` | 59 of 59 | 100.0% |
| `src/lib/merge.js` | 134 of 134 | 100.0% |
| `src/lib/metrics.js` | 243 of 243 | 100.0% |
| `src/lib/policy.js` | 4 of 4 | 100.0% |
| `src/lib/priority.js` | 80 of 80 | 100.0% |
| `src/lib/providers.js` | 11 of 11 | 100.0% |
| `src/lib/sources/canvasFeed.js` | 85 of 85 | 100.0% |
| `src/panel/mock.js` | 280 of 280 | 100.0% |
| `src/panel/savePrompt.js` | 30 of 30 | 100.0% |
| `src/panel/shell.js` | 45 of 45 | 100.0% |
| `src/panel/views/parts.js` | 105 of 105 | 100.0% |
| `src/panel/views/startArt.js` | 16 of 16 | 100.0% |
| `src/lib/calendar.js` | 496 of 497 | 99.8% |
| `src/lib/store.js` | 176 of 178 | 98.9% |
| `src/lib/parse.js` | 154 of 156 | 98.7% |
| `src/panel/views/week.js` | 149 of 151 | 98.7% |
| `src/lib/estimator.js` | 147 of 149 | 98.7% |
| `src/lib/agentspec.js` | 256 of 260 | 98.5% |
| `src/lib/mailEvents.js` | 802 of 817 | 98.2% |
| `src/lib/memory.js` | 207 of 212 | 97.6% |
| `src/lib/chats.js` | 67 of 69 | 97.1% |
| `netlify/functions/canvas-feed.mjs` | 152 of 157 | 96.8% |
| `src/panel/app.js` | 302 of 313 | 96.5% |
| `src/lib/replanner.js` | 154 of 160 | 96.2% |
| `src/site/evening.js` | 397 of 413 | 96.1% |
| `src/background/service-worker.js` | 171 of 178 | 96.1% |
| `src/lib/sources/sources.js` | 168 of 175 | 96.0% |
| `src/panel/theme.js` | 45 of 47 | 95.7% |
| `src/panel/views/activities.js` | 152 of 160 | 95.0% |
| `src/lib/guide.js` | 335 of 353 | 94.9% |
| `src/panel/mailbridge.js` | 71 of 75 | 94.7% |
| `src/lib/sources/googleCalendar.js` | 286 of 303 | 94.4% |
| `src/panel/views/calendar.js` | 89 of 95 | 93.7% |
| `src/lib/habits.js` | 258 of 277 | 93.1% |
| `src/lib/gemini.js` | 80 of 86 | 93.0% |
| `src/lib/scheduler.js` | 388 of 419 | 92.6% |
| `src/panel/ui.js` | 271 of 303 | 89.4% |
| `src/lib/util.js` | 85 of 96 | 88.5% |
| `src/panel/tour.js` | 203 of 231 | 87.9% |
| `src/lib/cloud.js` | 298 of 340 | 87.6% |
| `src/panel/views/manage.js` | 125 of 143 | 87.4% |
| `src/panel/core.js` | 1094 of 1257 | 87.0% |
| `src/panel/views/onboarding.js` | 136 of 157 | 86.6% |
| `src/panel/views/today.js` | 274 of 320 | 85.6% |
| `src/panel/insight.js` | 214 of 257 | 83.3% |
| `netlify/functions/agent.mjs` | 231 of 292 | 79.1% |
| `src/panel/views/commitments.js` | 222 of 284 | 78.2% |
| `src/panel/setup.js` | 214 of 276 | 77.5% |
| `src/panel/views/plan.js` | 292 of 382 | 76.4% |
| `src/panel/views/mail.js` | 32 of 42 | 76.2% |
| `src/lib/sync.js` | 188 of 247 | 76.1% |
| `src/lib/agentllm.js` | 354 of 467 | 75.8% |
| `src/lib/agentops.js` | 393 of 522 | 75.3% |
| `src/lib/agent.js` | 588 of 784 | 75.0% |
| `src/lib/outline.js` | 90 of 123 | 73.2% |
| `src/lib/ai.js` | 140 of 204 | 68.6% |
| `src/lib/canvas.js` | 162 of 237 | 68.4% |
| `src/panel/views/palette.js` | 95 of 143 | 66.4% |
| `src/lib/sources/gmail.js` | 207 of 321 | 64.5% |
| `src/panel/views/signin.js` | 294 of 456 | 64.5% |
| `src/panel/views/memory.js` | 83 of 132 | 62.9% |
| `src/panel/autoplay.js` | 147 of 240 | 61.2% |
| `src/panel/views/account.js` | 237 of 393 | 60.3% |
| `src/panel/views/crew.js` | 268 of 493 | 54.4% |
| `src/panel/views/agent.js` | 224 of 428 | 52.3% |
| `src/panel/views/insights.js` | 96 of 197 | 48.7% |
| `src/panel/views/guide.js` | 79 of 174 | 45.4% |
| `src/panel/views/create.js` | 60 of 142 | 42.3% |
| `src/panel/views/calendars.js` | 201 of 496 | 40.5% |

## What is counted

Blank lines and comment lines are not counted. A line is covered if any part of it ran. Python scripts, HTML, CSS and SQL are not measured. `src/config.js` is left out (settings only).
