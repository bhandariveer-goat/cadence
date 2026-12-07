// The planning pipeline, with no DOM in it.
//
// The panel used to own this; it lives here so the background service worker
// can re-plan after an autosync without touching the UI. Given a state object
// it merges every calendar source, re-estimates, re-ranks and rebuilds the plan.

import { estimate, classify } from './estimator.js';
import { prioritize, isStale } from './priority.js';
import { replan } from './scheduler.js';
import { expandActivities, expandSeries } from './calendar.js';
import { commitmentTasks, fixedActivities, noteActiveDays } from './habits.js';
import { addDays, startOfDay, dateKey, DAY } from './util.js';
import { sourceEvents, sourceAssignments } from './sources/sources.js';
import { dayWindows, dayCeiling, schoolBlocks, pruneDayModel, DAY as DAYMODEL } from './daymodel.js';
import { modelFor } from './memory.js';
import { wholeMinutes, realMoment, MAX_TASK_MINUTES } from './clock.js';

// An estimate as whole minutes, whatever it was stored as: "45" from a model
// is 45 (added to a number it made "4530"), 12.5 is 13, and anything over a
// hundred hours is a hundred hours. Nothing usable is null.
const minutesOf = (v) => { const n = wholeMinutes(v, 1, Infinity); return n == null ? null : Math.min(n, MAX_TASK_MINUTES); };

// Calendars that are the student's own, where they say themselves whether
// something takes their time: their Google account, a Google, Outlook or
// iCloud link, and a calendar file they imported.
const OWN_CALENDARS = new Set(['google', 'googleFeed', 'outlookFeed', 'icloudFeed', 'ics']);

/**
 * Does this calendar item take the student's time? One rule for every source:
 *   - anything marked free (TRANSP:TRANSPARENT, "Show as available", or
 *     busy: false, as a declined invitation is) does not;
 *   - Cadence's own blocks written to Google Calendar do not: they are the
 *     plan itself, and reading them back as busy moved the plan away from
 *     them on every sync;
 *   - a timed item does;
 *   - an all-day item does only when the student's own calendar marks it busy
 *     (a tournament, a travel day). A holiday, a birthday, a reminder or a
 *     "no school" day is shown on the calendar but blocks nothing: calendars
 *     make all-day items free unless someone chooses otherwise. All-day items
 *     from Canvas and found in email never block a whole day.
 */
export function blocksTime(e) {
  if (!e || e.busy === false || e.transparent || e.mine) return false;
  if (!e.allDay) return true;
  return e.opaque === true && OWN_CALENDARS.has(e.source);
}

/** Everything that blocks time: school, imported events, connected calendars, fixed commitments. */
export function allBusy(st) {
  const days = (st.settings?.lookaheadDays ?? 14) + 2;
  return [
    ...(st.busy || []).filter(blocksTime),
    ...schoolBlocks(st, new Date(), days),
    ...sourceEvents(st).filter(blocksTime),
    ...expandActivities(fixedActivities(st), new Date(), days),
    ...expandActivities(st.activities || [], new Date(), days)
  ];
}

/**
 * Settings as the planning engine wants them: free time per date, and the most
 * any one date may carry. Used for ranking and feasibility, where the question
 * is "could this fit at all", not "how heavy should tonight be".
 */
export function planContext(st) {
  return {
    availability: dayWindows(st),
    settings: {
      ...st.settings,
      dailyCapacityMin: DAYMODEL.ceilingSchoolDay,
      capFor: (day) => dayCeiling(st, day)
    }
  };
}

/** Whether an assignment still needs time planned: open, not hidden, not too
    old, and with a due date (or added by the student, or picked to do first). */
export function plannable(t, st) {
  if (t.status === 'done' || st.dismissed?.[t.id] || isStale(t)) return false;
  return !!(t.due || t.source === 'manual' || t.pinned);
}

/**
 * The upcoming times of repeating events from imported calendar files, added
 * to busy as the weeks pass. A file is read once, when it is imported, so its
 * repeats used to stop where that first reading did, about six weeks on. The
 * ids are the ones the import gave, so nothing is added twice. Past times of
 * these events are let go after a week: the rule can make them again.
 */
export function refreshImported(st, now = new Date()) {
  const series = Array.isArray(st.icsSeries) ? st.icsSeries : [];
  if (!series.length) return;
  st.busy ||= [];
  const from = +addDays(startOfDay(now), -1);
  const to = +addDays(now, (st.settings?.lookaheadDays ?? 14) + 30);
  const have = new Set(st.busy.map((b) => b.id));
  for (const s of series) {
    let more = [];
    try { more = expandSeries(s, from, to); } catch { /* one broken rule is skipped, not the plan */ }
    for (const e of more) if (!have.has(e.id)) { st.busy.push(e); have.add(e.id); }
  }
  const renewable = new Set(series.map((s) => s.uid).filter(Boolean));
  const weekAgo = +addDays(startOfDay(now), -7);
  st.busy = st.busy.filter((b) => !(b.source === 'ics' && renewable.has(b.uid) && +new Date(b.end) < weekAgo));
}

/** Clears out what is no longer needed: assignments too far overdue, ones
    finished over a month ago, and busy times that have passed (imported
    calendar files are kept). */
export function pruneTasks(st) {
  const monthAgo = Date.now() - 30 * DAY;
  for (const [id, t] of Object.entries(st.tasks)) {
    const oldDone = t.status === 'done' && t.completedAt && +new Date(t.completedAt) < monthAgo;
    if ((t.status !== 'done' && isStale(t)) || oldDone) delete st.tasks[id];
  }
  const yesterday = +addDays(startOfDay(new Date()), -1);
  st.busy = (st.busy || []).filter((b) => b.source === 'ics' || +new Date(b.end) > yesterday);

  // "Tonight I can stay up till 12" and "no school Friday" belong to a date,
  // so they expire with it.
  pruneDayModel(st);

  // The time log only feeds the speed model (which has already learned from
  // older entries) and the weekly review, so the newest 400 are plenty. It is
  // synced with the plan, and was growing without end.
  if ((st.logs || []).length > 400) st.logs = st.logs.slice(-400);
}

/**
 * Fold feed assignments into tasks. The Canvas API (when Cadence runs inside
 * Canvas) knows more — submissions, points, instructions — so the feed only
 * fills gaps and updates due dates; it never overwrites richer data.
 */
export function mergeSourceAssignments(st) {
  let added = 0;
  for (const a of sourceAssignments(st)) {
    const prev = st.tasks[a.id];
    if (!prev) {
      st.tasks[a.id] = { ...a };
      added++;
      continue;
    }
    if (a.due && a.due !== prev.due) prev.due = a.due;
    if (!prev.courseName && a.courseName) prev.courseName = a.courseName;
    if (!prev.url && a.url) prev.url = a.url;
    if (!prev.description && a.description) prev.description = a.description;
  }
  dropGoneFeedTasks(st);
  return added;
}

/** Nothing the student did is on this task: still to do, no estimate or
    extra time of their own, not pinned, no time logged, and no block of it
    started or done. Only such a task is removed when Canvas no longer has it. */
export function untouched(st, t) {
  if (!t || t.status !== 'todo' || minutesOf(t.userEstimateMin) || minutesOf(t.actualMin) || minutesOf(t.estimateBoost) || t.pinned) return false;
  if ((st.logs || []).some((l) => l?.taskId === t.id)) return false;
  return !(st.plan?.sessions || []).some((s) => s?.taskId === t.id && (s.done || s.startedAt || s.actualMin));
}

/** A task from the Canvas calendar feed that the feed's last good read no
    longer has, though it is due after that read (the feed lists everything
    from the day before it is read): deleted or unpublished in Canvas. It is
    removed unless the student did something with it. Only a list read from
    the link saved now counts: not a file (exported at some unknown time),
    nor the list of a link that was since removed or changed. */
function dropGoneFeedTasks(st) {
  const feed = st.sources?.canvasFeed;
  const read = +new Date(feed?.lastSync);
  if (!feed?.enabled || !feed.url || feed.readFrom !== feed.url || !feed.lastSync || !Number.isFinite(read) || !Array.isArray(feed.assignments)) return;
  const have = new Set(feed.assignments.map((a) => a?.id));
  for (const [id, t] of Object.entries(st.tasks)) {
    if (t?.source !== 'canvas-feed' || have.has(id)) continue;
    const due = +new Date(t.due);
    if (t.due && Number.isFinite(due) && due > read && untouched(st, t)) delete st.tasks[id];
  }
}

/** Estimates → ranking → schedule. Mutates and returns the state. */
export function recomputeState(st) {
  noteActiveDays(st);
  pruneTasks(st);
  refreshImported(st);
  mergeSourceAssignments(st);

  // The speed learned per class, minus any the student switched off (lib/memory.js).
  const model = modelFor(st);
  for (const t of Object.values(st.tasks)) {
    if (!t.category) t.category = classify(t);
    // A due date that is not a real date ("banana", from a broken sync or
    // change) is no date at all: the assignment stays, and is planned as one
    // with no due date, instead of every comparison with it failing quietly.
    if (t.due && !realMoment(t.due)) t.due = null;
    if (!minutesOf(t.userEstimateMin) && !minutesOf(t.aiEstimateMin)) {
      const e = estimate(t, model);
      t.heuristicMin = e.minutes;
      t.estimateWhy = e.rationale;
    }
    t.baseEstimateMin = minutesOf(t.userEstimateMin) || minutesOf(t.aiEstimateMin) || minutesOf(t.heuristicMin) || 30;
    t.estimateMin = Math.min(MAX_TASK_MINUTES, t.baseEstimateMin + (minutesOf(t.estimateBoost) || 0));
  }

  const busy = allBusy(st);
  const { availability, settings } = planContext(st);
  const homework = Object.values(st.tasks).filter((t) => plannable(t, st));
  const practice = commitmentTasks(st, new Date(), (st.settings.lookaheadDays ?? 14) - 1);
  const ranked = prioritize([...homework, ...practice], { availability, busy, settings });
  st.ranked = ranked.filter((t) => t.source !== 'commitment').map((t) => ({ id: t.id, priority: t.priority }));
  st.plan = replan(st, ranked, busy, settings);
  return st;
}

/**
 * Blocks the student has opted in to mirror on Google Calendar.
 *
 * Opt-in is per item — a commitment or an assignment — not a blanket setting,
 * so nothing appears on someone's real calendar without them asking for it.
 * The key is stable across re-plans (item + start time), which is what lets a
 * resync recognise an event it wrote earlier.
 *
 * Blocks that ended in the last day are here too, the one running now and the
 * ones done included. A sync reads Cadence's events back that far
 * (googleCalendar.js reconcileBlocks) and deletes any it does not find here,
 * which took a long block off the calendar while it was still running, and a
 * finished one as soon as it was marked done.
 */
export function pushableBlocks(st, { daysAhead = 21 } = {}) {
  const now = Date.now();
  const until = now + daysAhead * DAY;
  const since = now - DAY;
  const out = [];

  for (const s of st.plan?.sessions || []) {
    const at = +new Date(s.start);
    const end = +new Date(s.end);
    // A block without a real start and end is left out: it has no time to put
    // on the calendar, and making the key of one with no real start threw,
    // which stopped the whole sync.
    if (!(end > since) || !(at <= until) || !(end > at)) continue;

    const commitment = s.commitmentId ? (st.commitments || []).find((c) => c.id === s.commitmentId) : null;
    const task = s.taskId ? st.tasks[s.taskId] : null;
    const item = commitment || task;
    if (!item?.pushToGoogle) continue;

    const itemId = commitment ? commitment.id : task.id;
    out.push({
      key: `${itemId}|${new Date(s.start).toISOString()}`,
      itemId,
      title: commitment ? `${s.title} (Cadence)` : `${s.title}${s.parts > 1 ? ` · part ${s.part}/${s.parts}` : ''}`,
      start: s.start,
      end: s.end,
      description: commitment
        ? `${commitment.why ? `${commitment.why}\n\n` : ''}Scheduled by Cadence.`
        : `${task?.courseName ? `${task.courseName}. ` : ''}Scheduled by Cadence.${task?.url ? `\n${task.url}` : ''}`
    });
  }
  return out;
}

/** Items currently opted in, for the settings screen. */
export function pushedItems(st) {
  return [
    ...(st.commitments || []).filter((c) => c.pushToGoogle && !c.archived).map((c) => ({ id: c.id, title: c.title, kind: 'commitment', color: c.color })),
    ...Object.values(st.tasks || {}).filter((t) => t.pushToGoogle && t.status !== 'done').map((t) => ({ id: t.id, title: t.title, kind: 'assignment', color: null }))
  ];
}
