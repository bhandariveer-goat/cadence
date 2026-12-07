// Random weeks for the planner's invariant tests, and the check of every rule
// a plan must keep (see scripts/planner_test.js for the rules). A module of
// its own, with relative imports, so the browser test page and the macOS
// JavaScript shell (jsc, for replaying one seed) can both load it.

import { recomputeState, allBusy } from '../src/lib/replanner.js';
import { DEFAULT_STATE } from '../src/lib/store.js';
import { workWindows, dayCap, overrideFor } from '../src/lib/daymodel.js';
import { newCommitment, sessionMinutes } from '../src/lib/habits.js';
import { atMoment } from '../src/site/evening.js';
import { MIN, DAY, addDays, startOfDay, dateKey, spanOn } from '../src/lib/util.js';

// ------------------------------------------------------------ random weeks

/** A small, fast generator of repeatable random numbers (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const chance = (p) => next() < p;
  return { next, int, pick, chance };
}
export const hhmm = (h, m = 0) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

// Mondays to start from: an ordinary February, the week US clocks spring
// forward (March 8 2026), and the week they fall back (November 1 2026).
const BASES = [new Date(2026, 1, 9), new Date(2026, 2, 2), new Date(2026, 9, 26)];

/**
 * A random student's week and the moment it is planned at. Everything a
 * student can set is in range here (the app checks what is typed): school
 * days and hours, bedtimes either side of midnight, one-day changes, busy
 * events, activities at set times and flexible ones, and assignments due in
 * the past, tonight, this week and later, some finished, some part done.
 */
export function plannerCase(seed, { tasks: count = null } = {}) {
  const r = rng(seed);
  const base = r.pick(BASES);
  // Mostly an afternoon or evening, sometimes the small hours (inside last night's window).
  const now = new Date(+addDays(base, r.int(0, 6)) + (r.chance(0.12) ? r.int(5, 70) : r.int(6 * 60, 23 * 60 + 50)) * MIN);
  now.setSeconds(0, 0);
  const st = structuredClone(DEFAULT_STATE);
  st.profile = { ...st.profile, name: 'Test', onboarded: true };
  st.account = { ...st.account, mode: 'local', name: 'Test' };
  st.settings.lookaheadDays = 14;

  st.school = {
    ...st.school,
    days: r.chance(0.9) ? [1, 2, 3, 4, 5] : [1, 2, 3, 4],
    start: hhmm(r.int(7, 8), r.pick([0, 15, 30, 45])),
    end: hhmm(r.int(13, 15), r.pick([0, 15, 30, 45])),
    off: {}, early: {}
  };
  if (r.chance(0.3)) st.school.off[dateKey(addDays(now, r.int(0, 10)))] = true;
  if (r.chance(0.3)) st.school.early[dateKey(addDays(now, r.int(0, 10)))] = hhmm(12, r.pick([0, 30]));
  st.sleep = { bed: r.pick(['21:30', '22:00', '22:30', '23:00', '23:30', '00:00', '00:30', '01:00']), wake: r.pick(['06:00', '06:30', '07:00', '08:00']) };

  st.dayOverrides = {};
  for (let i = 0; i < r.int(0, 3); i++) {
    const k = dateKey(addDays(now, r.int(0, 6)));
    st.dayOverrides[k] = r.pick([
      { budgetMin: r.pick([20, 45, 60, 90, 150]) },
      { off: true },
      { startAt: hhmm(r.int(17, 20), r.pick([0, 30])) },
      { until: r.pick(['23:45', '00:00', '00:30', '01:00']) },
      { budgetMin: r.pick([30, 90]), until: '00:30' }
    ]);
  }

  st.busy = [];
  for (let i = 0; i < r.int(0, 8); i++) {
    const s = new Date(+startOfDay(addDays(now, r.int(-1, 12))) + r.int(14 * 60, 22 * 60) * MIN);
    st.busy.push({ id: `b${i}`, title: `Event ${i}`, source: 'manual', start: s.toISOString(), end: new Date(+s + r.pick([30, 45, 60, 90, 180]) * MIN).toISOString() });
  }

  st.commitments = [];
  for (let i = 0; i < r.int(0, 3); i++) {
    const fixed = r.chance(0.5);
    const startH = r.int(15, 19);
    st.commitments.push(newCommitment({
      id: `c${i}`, kind: r.pick(['sport', 'practice', 'club', 'work']), title: `Activity ${i}`,
      schedule: fixed ? { mode: 'fixed', days: [r.int(1, 5), r.int(0, 6)], start: hhmm(startH, r.pick([0, 30])), end: hhmm(startH + r.int(1, 2), r.pick([0, 30])) } : { mode: 'flexible' },
      target: { sessions: r.int(1, 5), minutes: r.pick([20, 30, 45, 60]) },
      time: fixed ? 'any' : r.pick(['any', 'any', 'evening', 'afternoon'])
    }));
  }

  st.tasks = {};
  const n = count ?? r.int(0, 30);
  const courses = ['Biology', 'Calculus', 'English', 'History', 'Spanish'];
  for (let i = 0; i < n; i++) {
    const dueIn = r.pick([-4320, -600, -30, 90, 240, 600, 1440, 2880, 4320, 7200, 14400, 25000]) + r.int(0, 600);
    st.tasks[`t${i}`] = {
      id: `t${i}`, title: `Task ${i}`, courseName: r.pick(courses), courseId: `k${r.int(1, 5)}`,
      source: r.pick(['manual', 'canvasFeed']), status: r.chance(0.1) ? 'done' : 'todo',
      due: r.chance(0.95) ? new Date(+now + dueIn * MIN).toISOString() : null,
      userEstimateMin: r.pick([5, 7, 10, 12, 15, 17, 25, 30, 33, 45, 52, 60, 90, 120, 180, 300, 600]),
      points: r.pick([5, 10, 50, 100]), pinned: r.chance(0.05)
    };
  }
  return { st, now, seed };
}

// ------------------------------------------------------------ the rules

export const span = (s) => [+new Date(s.start), +new Date(s.end)];
export const clock = (t) => { const d = new Date(t); return `${dateKey(d)} ${hhmm(d.getHours(), d.getMinutes())}`; };

/** The work hours of a date as moments: the end may be after midnight. */
export function windowsOf(st, day) {
  return workWindows(st, day).map((w) => {
    const [s, e] = spanOn(day, w.start, w.end);
    return [+s, +e];
  });
}

/** The date whose evening a moment belongs to: a block at 12:15am inside
    last night's window is last night's, not today's. */
export function owningDay(st, t) {
  const day = startOfDay(new Date(t));
  const prev = addDays(day, -1);
  if (windowsOf(st, prev).some(([s, e]) => t >= s && t < e)) return dateKey(prev);
  return dateKey(day);
}

/**
 * Every rule a planned week breaks, as sentences naming the block. Empty when
 * the plan keeps them all.
 */
export function planProblems(st, now, { skip = [] } = {}) {
  const bad = [];
  const plan = st.plan;
  if (!plan || !Array.isArray(plan.sessions)) return ['no plan'];
  const sessions = plan.sessions;
  const fresh = sessions.filter((s) => !s.done && !s.startedAt);

  // 9: real time spans.
  for (const s of sessions) {
    const [a, b] = span(s);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(s.minutes) || s.minutes <= 0) bad.push(`9 block ${s.title} has a broken time (${s.start}, ${s.end}, ${s.minutes})`);
    else if (!s.done && Math.abs((b - a) / MIN - s.minutes) > 0.01) bad.push(`9 block ${s.title} ${clock(a)} lasts ${(b - a) / MIN} min but says ${s.minutes}`);
  }
  // 7: nothing new in the past.
  for (const s of fresh) if (span(s)[0] < +now) bad.push(`7 block ${s.title} starts ${clock(span(s)[0])}, before now ${clock(now)}`);

  // 1: no overlaps among blocks still to do (a running block by when it really runs).
  const live = sessions.filter((s) => !s.done).map((s) => (s.startedAt ? { s, a: +new Date(s.startedAt), b: +new Date(s.startedAt) + s.minutes * MIN } : { s, a: span(s)[0], b: span(s)[1] }))
    .sort((x, y) => x.a - y.a);
  for (let i = 1; i < live.length; i++) {
    if (live[i].a < live[i - 1].b) bad.push(`1 ${live[i - 1].s.title} ${clock(live[i - 1].a)} and ${live[i].s.title} ${clock(live[i].a)} overlap`);
  }

  // 2: nothing on top of busy time.
  const busy = atMoment(now, () => allBusy(st)).map((b) => ({ b, a: +new Date(b.start), z: +new Date(b.end) }));
  for (const s of fresh) {
    const [a, b] = span(s);
    const hit = busy.find((x) => a < x.z && x.a < b);
    if (hit) bad.push(`2 ${s.title} ${clock(a)}-${clock(b)} is on top of ${hit.b.title} ${clock(hit.a)}-${clock(hit.z)}`);
  }

  // 3: inside the day's work hours (yesterday's window may run past midnight).
  for (const s of fresh) {
    const [a, b] = span(s);
    const day = startOfDay(new Date(a));
    const wins = [...windowsOf(st, addDays(day, -1)), ...windowsOf(st, day)];
    if (!wins.some(([ws, we]) => a >= ws && b <= we)) bad.push(`3 ${s.title} ${clock(a)}-${clock(b)} is outside the day's work hours`);
  }

  // 4 and 5: no more than each assignment needs, nothing for finished work.
  const per = new Map();
  for (const s of sessions) {
    const k = s.commitmentId ? `${s.commitmentId}|${owningDay(st, span(s)[0])}` : s.taskId;
    const v = per.get(k) || { done: 0, todo: 0, s };
    if (s.done) v.done += s.minutes; else v.todo += s.minutes;
    per.set(k, v);
  }
  for (const [k, v] of per) {
    if (v.s.commitmentId) {
      const c = st.commitments.find((x) => x.id === v.s.commitmentId);
      if (c && v.todo > sessionMinutes(c)) bad.push(`4 activity ${c.title} has ${v.todo} min planned on ${k.split('|')[1]}, more than its ${sessionMinutes(c)}`);
      continue;
    }
    const t = st.tasks[k];
    if (!t) continue;
    if (t.status === 'done' && v.todo) bad.push(`5 ${t.title} is done but has ${v.todo} min planned`);
    if (v.todo && v.done + v.todo > t.estimateMin) bad.push(`4 ${t.title} has ${v.done} min done and ${v.todo} planned, more than its ${t.estimateMin}`);
  }

  // 6: a day over its limit (or the number set for it) must be listed as stretched.
  // Work already done counts only for tonight, the evening now is in.
  const tonight = owningDay(st, +now);
  const byDay = new Map();
  for (const s of sessions) {
    const k = owningDay(st, span(s)[0]);
    if (s.done && k !== tonight) continue;
    byDay.set(k, (byDay.get(k) || 0) + s.minutes);
  }
  const limitOf = (k) => {
    const day = new Date(`${k}T12:00:00`);
    const set = overrideFor(st, day);
    return Number.isFinite(set?.budgetMin) ? set.budgetMin : set?.off ? 0 : dayCap(st, day, plan.level);
  };
  const stretched = new Set(plan.stretchDays || []);
  for (const [k, minutes] of byDay) {
    if (minutes > limitOf(k) && !stretched.has(k) && !skip.includes(6)) bad.push(`6 ${k} carries ${minutes} min, over its ${limitOf(k)}, and is not listed as stretched`);
  }
  // ...and a day listed as stretched really is over its limit.
  for (const k of stretched) if ((byDay.get(k) || 0) <= limitOf(k)) bad.push(`6 ${k} is listed as stretched but carries ${byDay.get(k) || 0} of its ${limitOf(k)} min`);

  // 8: everything open is planned in full, or listed.
  const listed = new Set([...(plan.unplaced || []), ...(plan.late || [])].map((u) => u.taskId));
  for (const t of Object.values(st.tasks)) {
    if (t.status === 'done' || !(t.due || t.source === 'manual' || t.pinned)) continue;
    if (t.due && +new Date(t.due) < +now - 30 * DAY) continue;
    const v = per.get(t.id) || { done: 0, todo: 0 };
    const short = t.estimateMin - v.done - v.todo;
    // A remainder under ten minutes of something partly planned is let go;
    // anything with nothing planned at all must be listed, however small.
    if ((short >= 10 || (short > 0 && !v.todo)) && !listed.has(t.id)) bad.push(`8 ${t.title} is ${short} min short and not listed as not fitting`);
  }
  return bad;
}

/** Plans a case at its moment, as the app does. */
export const plan = (c) => atMoment(c.now, () => recomputeState(c.st));
/** The plan's blocks as plain data, without their random ids, for comparing. */
export const shape = (st) => (st.plan?.sessions || []).map((s) => `${s.taskId || ''}|${s.commitmentId || ''}|${s.start}|${s.end}|${s.minutes}|${!!s.done}`);
