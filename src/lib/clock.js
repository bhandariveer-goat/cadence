// One place that decides whether a clock time, a date or a number of minutes
// is real. Everything that stores one or plans with one asks here: the
// assistant's changes, the settings sheets, the planner reading a saved plan.
//
// Shape alone is not enough. "25:00" and "7:75" look like times, "2026-02-30"
// looks like a date, and "45" from a model is text, which added to a number
// gives "4530". Each of these used to reach the planner and quietly make a
// wrong week. A value that is not real is refused (null), never stretched
// into something that only looks right.

/** "HH:MM" for a time of day from 0:00 to 23:59, padded ("7:05" -> "07:05").
    "24:00" is midnight, "00:00". Anything else (25:00, 7:5, 12:60, "7pm") is
    null. */
export function clockTime(v) {
  const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h === 24 && mi === 0) return '00:00';
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** Minutes after midnight of a valid clock time, or null. */
export function clockMinutes(v) {
  const t = clockTime(v);
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

/** "YYYY-MM-DD" when it is a date on the calendar (no February 30, no month
    13), else null. */
export function calendarDate(v) {
  const m = String(v ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const x = new Date(y, mo - 1, d);
  return x.getFullYear() === y && x.getMonth() === mo - 1 && x.getDate() === d ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** A moment (an ISO time, a Date or milliseconds) that is a real date between
    the years 2000 and 2100, as a Date; else null. */
export function realMoment(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const d = v instanceof Date ? new Date(+v) : new Date(v);
  const t = +d;
  if (!Number.isFinite(t)) return null;
  const y = d.getFullYear();
  return y >= 2000 && y <= 2100 ? d : null;
}

/** A whole number of minutes between `lo` and `hi`, from a number or a string
    of digits ("45"), rounded; else null. */
export function wholeMinutes(v, lo = 1, hi = MAX_TASK_MINUTES) {
  const n = typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= lo && r <= hi ? r : null;
}

// The most one assignment is planned for: a hundred hours. Not a rule about
// work, a guard against a broken number ("100000 minutes") filling every
// evening for weeks.
export const MAX_TASK_MINUTES = 6000;

/** Is this a bedtime: in the evening (6pm on) or the small hours (up to 5am),
    which is what "tonight" means to the planner (lib/daymodel.js)? */
export function isBedtime(v) {
  const m = clockMinutes(v);
  return m != null && (m >= 18 * 60 || m <= 5 * 60);
}

/** Is this a waking time: from 4am to before 2pm? */
export function isWakeTime(v) {
  const m = clockMinutes(v);
  return m != null && m >= 4 * 60 && m < 14 * 60;
}

/** Does a one-off "stop by" time make sense? Any time does, except between
    5am and 8am: up to 5am is still tonight (lib/daymodel.js), and from 8am
    on is a time on that day ("only until 11 on Saturday"), but 5:30am is
    neither, and read as this morning it took the whole day's time away. */
export function isUntil(v) {
  const m = clockMinutes(v);
  return m != null && (m <= 5 * 60 || m >= 8 * 60);
}
