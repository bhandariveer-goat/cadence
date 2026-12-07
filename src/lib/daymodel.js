// What a day looks like, worked out per date instead of asked for.
//
// Cadence used to open with two questions: when do you want to work, and how
// much a night. Both were the wrong thing to ask. Students don't know, the
// answers were the same for every Tuesday whether or not Tuesday had a meet,
// and a day off from school still started homework at 3:45 because that was
// the "after school" window.
//
// So free time is derived. A day runs from waking to bed. School takes its
// hours on school days and nothing on days off. Whatever the calendar holds is
// subtracted by the scheduler. How much work lands on a day comes from how
// much work there is (see buildPlan), not from a slider.
//
// One-off changes belong to a date: "no school Friday", "I'm tired, 90
// minutes tonight", "I can stay up till midnight". They are stored against
// that date and expire with it.

import { atTime, addDays, startOfDay, dateKey, spanOn } from './util.js';
import { clockTime, isBedtime, isWakeTime, isUntil } from './clock.js';

// "HH:MM" to minutes after midnight and back (wrapping round midnight).
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
const fromMin = (t) => { const m = ((Math.round(t) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

// The saved hours, each checked (lib/clock.js) as it is read. A value that is
// not a real time, or not a bedtime ("25:00", "7:5", bed at 6am, from an old
// version or a broken sync) is read as the usual one instead: before, it made
// weeks with no time in them at all, or homework at 1am.
const USUAL = { bed: '22:30', wake: '07:00', schoolStart: '08:30', schoolEnd: '15:30' };
const bedOf = (st) => (isBedtime(st.sleep?.bed) ? clockTime(st.sleep.bed) : USUAL.bed);
const wakeOf = (st) => (isWakeTime(st.sleep?.wake) ? clockTime(st.sleep.wake) : USUAL.wake);

// The few numbers this model rests on, in one place.
export const DAY = {
  settleAfterSchool: 20,   // minutes between the last bell and the first block
  wakeUpBuffer: 90,        // nobody starts an essay the minute they wake up
  earliestFreeDay: '09:30',
  windDown: 30,            // stop this long before bed
  // Daily load is levelled between these: light weeks sit at the floor,
  // heavy weeks rise only as far as the work requires.
  floorMin: 75,
  stepMin: 15,
  ceilingSchoolDay: 240,
  ceilingFreeDay: 360,
  freeDayFactor: 1.5       // a day with no school can carry this much more
};

// A one-day change the student asked for ("I can stay up till 12 tonight"), if there is one.
export const overrideFor = (st, day) => st.dayOverrides?.[dateKey(day)] || null;

/** Is there school on this date? Weekday rule, minus the days marked off. */
export function isSchoolDay(st, day) {
  const sc = st.school || {};
  if (sc.off?.[dateKey(day)]) return false;
  return (sc.days || []).includes(new Date(day).getDay());
}

/** When school lets out on this date (an early-release day ends sooner). */
export function schoolEnd(st, day) {
  return clockTime(st.school?.early?.[dateKey(day)]) || clockTime(st.school?.end) || USUAL.schoolEnd;
}

/**
 * The hours work may be planned into on one date.
 * @returns {{start:string,end:string}[]} local clock times; end may be past midnight
 */
export function workWindows(st, day) {
  const o = overrideFor(st, day) || {};
  if (o.off) return [];

  let start;
  if (isSchoolDay(st, day)) start = fromMin(toMin(schoolEnd(st, day)) + DAY.settleAfterSchool);
  else start = fromMin(Math.max(toMin(wakeOf(st)) + DAY.wakeUpBuffer, toMin(DAY.earliestFreeDay)));

  // Bed past midnight is still "tonight": 00:30 means the window runs over.
  const bedMin = toMin(bedOf(st));
  const bed = bedMin < toMin('05:00') ? bedMin + 1440 : bedMin;
  let end = fromMin(bed - DAY.windDown);

  if (clockTime(o.startAt)) start = clockTime(o.startAt);
  // A stop time between 5am and 8am is neither tonight nor a time that day
  // (lib/clock.js isUntil): read as this morning, it took the whole day away.
  if (isUntil(o.until)) end = clockTime(o.until);
  // An end in the small hours belongs to tonight, not to this morning. And a
  // start at or after the end is no window at all: read as clock times it
  // would wrap round to most of tomorrow.
  const startMin = toMin(start);
  const endMin = toMin(end) <= toMin('05:00') ? toMin(end) + 1440 : toMin(end);
  if (endMin - startMin < 5) return [];
  return [{ start, end }];
}

/** The availability the scheduler asks for: a function of the date. */
export const dayWindows = (st) => (day) => workWindows(st, day);

/**
 * The date whose evening a moment belongs to (YYYY-MM-DD). With bed at 1am,
 * 12:15am is still the night before: its work counts against that night's
 * limit and any number set for it ("ninety minutes tonight"). Any other moment
 * belongs to its own date.
 */
export function eveningOf(st, at = new Date()) {
  const t = +new Date(at);
  const prev = addDays(startOfDay(new Date(t)), -1);
  for (const w of workWindows(st, prev)) {
    const [s, e] = spanOn(prev, w.start, w.end);
    if (t >= +s && t < +e) return dateKey(prev);
  }
  return dateKey(new Date(t));
}

/** How much a date can carry at the very most, before anything is levelled. */
export function dayCeiling(st, day) {
  const o = overrideFor(st, day);
  if (o?.off) return 0;
  if (Number.isFinite(o?.budgetMin)) return Math.max(0, o.budgetMin);
  const base = isSchoolDay(st, day) ? DAY.ceilingSchoolDay : DAY.ceilingFreeDay;
  const stated = st.settings?.maxDailyMin;
  return Number.isFinite(stated) && stated > 0 ? Math.min(base, stated) : base;
}

/**
 * The cap for one date at a given level. A stated budget for the day wins
 * outright: if she said ninety minutes tonight, tonight is ninety minutes.
 */
export function dayCap(st, day, level) {
  const o = overrideFor(st, day);
  if (o?.off) return 0;
  if (Number.isFinite(o?.budgetMin)) return Math.max(0, o.budgetMin);
  const scaled = isSchoolDay(st, day) ? level : Math.round(level * DAY.freeDayFactor);
  return Math.min(dayCeiling(st, day), scaled);
}

/** School itself, as calendar blocks, so the week view shows where the day goes. */
export function schoolBlocks(st, from = new Date(), days = 21) {
  const out = [];
  const sc = st.school || {};
  const start = clockTime(sc.start);
  if (!start || !clockTime(sc.end)) return out;
  for (let i = -1; i < days; i++) {
    const d = addDays(startOfDay(from), i);
    if (!isSchoolDay(st, d)) continue;
    const end = schoolEnd(st, d);
    if (toMin(end) <= toMin(start)) continue;
    out.push({
      id: `school_${dateKey(d)}`,
      title: sc.early?.[dateKey(d)] ? 'School (out early)' : 'School',
      start: atTime(d, start).toISOString(),
      end: atTime(d, end).toISOString(),
      source: 'school'
    });
  }
  return out;
}

/** Overrides and exceptions are for one date; drop them once it has passed.
    Yesterday's are kept until today is over: "I can stay up till 1 tonight"
    still holds at 12:30am. */
export function pruneDayModel(st, now = new Date()) {
  const keepFrom = dateKey(addDays(startOfDay(now), -1));
  for (const bag of [st.dayOverrides, st.school?.off, st.school?.early]) {
    for (const k of Object.keys(bag || {})) if (k < keepFrom) delete bag[k];
  }
}
