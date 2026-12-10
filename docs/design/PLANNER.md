# Design: the planner

How Cadence turns what is due and what is booked into a schedule. Code:
`src/lib/replanner.js` (the pipeline), `estimator.js`, `priority.js`,
`daymodel.js`, `scheduler.js`, `habits.js`, `memory.js`, `calendar.js`
(free time), `clock.js` (what counts as a real time).

## Goal

Every open assignment gets a place before it is due, spread so no night is
heavier than the work needs, around school, sleep, events and activities, and
the plan says plainly when something will not fit. It must never silently drop
work, and it must be repeatable: the same plan in gives the same schedule out.

## The pipeline

`recomputeState(state)` in `replanner.js` runs these steps in order, on the saved
plan, and returns it with a new `plan`:

1. **Tidy** (`pruneTasks`): drop assignments more than 30 days overdue, work
   finished over a month ago, and expired one-day changes.
2. **Refresh imports** (`refreshImported`, `mergeSourceAssignments`): expand the
   repeating events of imported calendar files over the coming weeks, and fold
   assignments from the calendar feed into tasks. An assignment the Canvas
   feed no longer lists is removed if the student did nothing with it.
3. **Estimate** (`estimator.js`): minutes for each task (below).
4. **Rank** (`priority.js`): score each task, soonest start-by first.
5. **Schedule** (`scheduler.js`): place blocks into free time.
6. **Report**: `plan.late` (booked after its due date), `plan.unplaced`
   (no room anywhere in two weeks), `plan.stretchDays` (days over their limit).

Commitments (activities) become tasks too (`habits.js commitmentTasks`), so one
scheduler places homework and practice together.

## Estimating time

`estimate(task, model)` returns minutes, a low and high, a confidence and a
**rationale** list that the interface shows ("Why this long?"). It is a
transparent heuristic over the assignment text and type, so it works offline.
The student's own number always wins (`userEstimateMin`), then an AI estimate
if one was made (`aiEstimateMin`), then the heuristic. `learn()` nudges a
per-class, per-category factor toward how long things really took (clamped to
0.4 to 3), using the times the student logged. Minutes are always whole numbers
(`clock.js wholeMinutes`).

## Ranking by "start-by", not "due"

`scoreTask` scores 0 to 1.5 from four parts: urgency (how soon the **start-by**
date is, where start-by is the last moment the work can begin given the free time
actually left), grade impact (points), effort (big work starts earlier), and
tightness (how little spare time there is). Weights are 0.42, 0.20, 0.16 and
0.22, plus a bump for pinned or in-progress work. Two things due Friday are not
equally urgent if one takes 20 minutes and the other six hours.

## What a day looks like

`daymodel.js` works out each day from facts instead of asking the student how
they like to work. For a date it knows if it is a school day, when school ends,
when the student wakes and sleeps (with safe defaults if a stored time is not
real), and any one-day override ("I can stay up till 12", "no school Friday").

Work windows run from a settling time after school until a wind-down before bed.
The constants live in one object, `DAY`:

| Constant | Value | Meaning |
| --- | --- | --- |
| `settleAfterSchool` | 20 min | Between the last bell and the first block |
| `wakeUpBuffer` | 90 min | Nobody starts an essay on waking |
| `windDown` | 30 min | Stop this long before bed |
| `floorMin` / `stepMin` | 75 / 15 | The lightest daily load tried, and the step up |
| `ceilingSchoolDay` / `ceilingFreeDay` | 240 / 360 | The heaviest load on a school day and a free day |

### An evening, not a calendar date

Work after midnight belongs to the **evening it started in**. `eveningOf()` and
`piece.day` carry this through the scheduler, so a stated budget ("ninety minutes
tonight") counts blocks at 12:20am against tonight, and a window that crosses
midnight, or a daylight-saving change, is built from dates (`util.spanOn`) rather
than fixed millisecond lengths.

## Scheduling

`buildPlan` places work in **levels**. It tries the lightest daily load (75
minutes) and raises it one step at a time (up to 240 on a school day) until
everything fits before it is due, so a light week stays light and a heavy week is
only as heavy as the work makes it.

Rules it keeps: no block longer than `sessionMaxMin` (45) without a break; blocks
no shorter than `sessionMinMin` (20) unless the work is smaller than that; big
assignments spread across days; everything finished `bufferHours` (12) before the
deadline where possible; no more than two blocks of the same thing in a row.

A day the student put a number on keeps it (`dayCap`, `firmDay`); the rest of the
week absorbs the difference.

When the levels run out, nothing is dropped. The scheduler then, in order: lets
days go past their limit (`stretchDays`), crams work in past a limit the student
set, and as a last resort books work after its due date (`late`). Only work with
no free time in the next two weeks is `unplaced`. The plan reports each, and the
student decides what to move.

Memory (`memory.js planPrefs`) can make the planner try a preference first (start
a class earlier because it tends to slip). If that would leave assigned work short
of room, the plain plan is used instead: a habit is worth following, not worth a
missed deadline.

### Blocks that already happened

`replan` keeps blocks that are done or running. `settleBlock` moves a block to when
it really happened (started early, stopped, finished late) so new work is never
booked on top of it. A block marked started is shown running from `startedAt`.
Finished blocks of an open task stay as busy time.

## Free time and busy time

`calendar.js freeSlots` is the work window minus busy time. `replanner.js
blocksTime` is the **one rule** for whether an event takes time:

- an event the calendar marks free or transparent never blocks;
- Cadence's own events read back from Google never block;
- an all-day event blocks only if it is opaque and from one of the student's own
  calendars;
- everything else blocks.

## Correctness checks

- `scripts/planner_test.js` plans 300 random weeks each run and checks nine rules
  (real time spans; nothing new in the past; no overlapping blocks; nothing on
  busy time; inside work hours; no more than each assignment needs; nothing for
  finished work; a day over its limit is listed as stretched; everything open is
  planned in full or listed). `scripts/planner_cases.js` holds the generator and
  the rules.
- Every stored time, date and number is checked by range in `clock.js`, so a value
  that merely looks like a time ("25:00") cannot reach the planner.
- Performance: planning 100 assignments takes about 100 ms; 500 about 500 ms
  (JavaScriptCore).

## Intended versus actual

| Intent | Today |
| --- | --- |
| A block moved to another day keeps its Google event | It is deleted and added again (see INTEGRATIONS) |
| Estimates improve with use | They do, per class and category, but only after several logged times per category |
| Work with no free time is reported | It is, but the student must act; Cadence never moves school, sleep or events by itself |
