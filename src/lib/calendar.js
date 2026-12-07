// Free-time model: weekly availability minus real calendar events.
// Also contains a small .ics parser so a Google/Apple/Outlook calendar export
// can be dropped in without any OAuth setup.

import { addDays, startOfDay, dateKey, overlap, spanOn, MIN } from './util.js';
import { clockTime } from './clock.js';

/**
 * Free slots between `from` and `to`, already trimmed by busy events.
 *
 * Each slot says which date's window it came from (`day`, YYYY-MM-DD). That is
 * not always the date it falls on: with bed at 1am, 12:15am is still the
 * evening before, and counts against that evening's limit, not the next day's.
 * The day before `from` is looked at too, for a window that runs past
 * midnight into it.
 * @returns {{start:Date,end:Date,day:string}[]} sorted, non-overlapping
 */
export function freeSlots(from, to, availability, busy = [], opts = {}) {
  const minLen = (opts.sessionMinMin ?? 20) * MIN;
  const out = [];
  const busyRanges = busy
    .map((b) => ({ start: new Date(b.start), end: new Date(b.end) }))
    .filter((b) => b.end > from && b.start < to)
    .sort((a, b) => a.start - b.start);

  for (let day = addDays(startOfDay(from), -1); day <= to; day = addDays(day, 1)) {
    // Availability is a function of the date (lib/daymodel.js). A plain
    // weekly map is still accepted, which keeps this usable on its own.
    const windows = typeof availability === 'function'
      ? availability(day)
      : (availability?.[dateKey(day)] || availability?.[day.getDay()] || []);
    for (const w of windows) {
      if (!clockTime(w?.start) || !clockTime(w?.end)) continue;
      // A window that crosses midnight ends on the next date (util.spanOn).
      let [start, end] = spanOn(day, clockTime(w.start), clockTime(w.end));
      if (end <= from || start >= to) continue;
      // Blocks that start "now" snap to the next quarter hour — 3:30, not 3:21.
      if (start < from) start = new Date(Math.ceil(+from / (15 * MIN)) * 15 * MIN);
      if (end > to) end = new Date(to);

      // Subtract every busy block that intersects this window.
      let pieces = [{ start, end }];
      for (const b of busyRanges) {
        const next = [];
        for (const p of pieces) {
          if (!overlap(p.start, p.end, b.start, b.end)) { next.push(p); continue; }
          if (b.start > p.start) next.push({ start: p.start, end: new Date(Math.min(+b.start, +p.end)) });
          if (b.end < p.end) next.push({ start: new Date(Math.max(+b.end, +p.start)), end: p.end });
        }
        pieces = next;
      }
      const key = dateKey(day);
      for (const p of pieces) if (p.end - p.start >= minLen) out.push({ ...p, day: key });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Total free minutes in a window: the number priority scoring leans on.
    Each date's minutes are capped by that date's limit, counting a window
    that runs past midnight as the evening it started on. */
export function freeMinutesBetween(from, to, availability, busy, opts) {
  if (to <= from) return 0;
  const cap = (opts?.dailyCapacityMin ?? 180);
  const capFor = typeof opts?.capFor === 'function' ? opts.capFor : () => cap;
  const byDay = new Map();
  for (const s of freeSlots(from, to, availability, busy, opts)) {
    const k = s.day || dateKey(s.start);
    byDay.set(k, (byDay.get(k) || 0) + (s.end - s.start) / MIN);
  }
  // Free time on the calendar isn't the same as homework capacity.
  let total = 0;
  for (const [k, mins] of byDay) total += Math.min(mins, capFor(new Date(`${k}T12:00:00`)));
  return total;
}

// ---------------------------------------------------------------- ICS import
//
// A calendar file (RFC 5545) as busy blocks: a Google, Outlook or iCloud
// link, a Canvas feed, or a file the student imports. How it is read:
//
//   - The whole file is read first, so a changed or called-off single time of
//     a repeating event (a RECURRENCE-ID) replaces that time, and an event
//     marked STATUS:CANCELLED blocks nothing.
//   - Only an event's own lines count: a reminder inside it (VALARM) has its
//     own SUMMARY and DESCRIPTION, which used to replace the event's title.
//   - Repeats are worked out on the calendar's own clock (its TZID), then
//     turned into real moments: a Tuesday 9:30pm class in Los Angeles is a
//     Wednesday 12:30am for a student in New York, every week, through both
//     places' daylight-saving changes.
//   - What it cannot read is said, not guessed silently (readICS notes): a
//     repeat pattern it does not know blocks only its first time, and a time
//     zone it cannot place is read as this device's.

/** Joins the lines a calendar file wraps (a line starting with a space or tab continues the one before). */
function unfold(text) {
  return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
}

// Outlook names time zones the Windows way. The usual ones, as names a
// browser knows.
const WINDOWS_ZONES = {
  'eastern standard time': 'America/New_York', 'us eastern standard time': 'America/Indiana/Indianapolis',
  'central standard time': 'America/Chicago', 'central standard time (mexico)': 'America/Mexico_City',
  'canada central standard time': 'America/Regina', 'mountain standard time': 'America/Denver',
  'mountain standard time (mexico)': 'America/Mazatlan', 'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles', 'pacific standard time (mexico)': 'America/Tijuana',
  'alaskan standard time': 'America/Anchorage', 'aleutian standard time': 'America/Adak',
  'hawaiian standard time': 'Pacific/Honolulu', 'atlantic standard time': 'America/Halifax',
  'newfoundland standard time': 'America/St_Johns', 'sa western standard time': 'America/La_Paz',
  'sa pacific standard time': 'America/Bogota', 'sa eastern standard time': 'America/Cayenne',
  'e. south america standard time': 'America/Sao_Paulo', 'argentina standard time': 'America/Buenos_Aires',
  'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik',
  'w. europe standard time': 'Europe/Berlin', 'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw', 'romance standard time': 'Europe/Paris',
  'e. europe standard time': 'Europe/Chisinau', 'gtb standard time': 'Europe/Bucharest',
  'fle standard time': 'Europe/Kiev', 'russian standard time': 'Europe/Moscow',
  'israel standard time': 'Asia/Jerusalem', 'turkey standard time': 'Europe/Istanbul',
  'arabian standard time': 'Asia/Dubai', 'india standard time': 'Asia/Calcutta',
  'china standard time': 'Asia/Shanghai', 'singapore standard time': 'Asia/Singapore',
  'taipei standard time': 'Asia/Taipei', 'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul', 'aus eastern standard time': 'Australia/Sydney',
  'e. australia standard time': 'Australia/Brisbane', 'cen. australia standard time': 'Australia/Adelaide',
  'w. australia standard time': 'Australia/Perth', 'new zealand standard time': 'Pacific/Auckland',
  'south africa standard time': 'Africa/Johannesburg', 'egypt standard time': 'Africa/Cairo',
  'utc': 'UTC', 'coordinated universal time': 'UTC'
};
// Outlook's display names, "(UTC-06:00) Central Time (US & Canada)", by the words after the offset.
const DISPLAY_ZONES = [
  ['eastern time (us & canada)', 'America/New_York'], ['central time (us & canada)', 'America/Chicago'],
  ['mountain time (us & canada)', 'America/Denver'], ['pacific time (us & canada)', 'America/Los_Angeles'],
  ['arizona', 'America/Phoenix'], ['alaska', 'America/Anchorage'], ['hawaii', 'Pacific/Honolulu'],
  ['atlantic time (canada)', 'America/Halifax'], ['dublin, edinburgh, lisbon, london', 'Europe/London'],
  ['amsterdam, berlin', 'Europe/Berlin'], ['brussels, copenhagen, madrid, paris', 'Europe/Paris'],
  ['chennai, kolkata, mumbai, new delhi', 'Asia/Calcutta'], ['beijing, chongqing, hong kong', 'Asia/Shanghai'],
  ['osaka, sapporo, tokyo', 'Asia/Tokyo'], ['canberra, melbourne, sydney', 'Australia/Sydney'],
  ['coordinated universal time', 'UTC']
];
const zoneClocks = new Map();

/** The zone's name when this browser knows it ("America/Chicago"), else ''. */
function ianaZone(name) {
  const zone = String(name || '').trim();
  if (!zone) return '';
  if (!zoneClocks.has(zone)) {
    let clock = null;
    try {
      clock = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
      });
    } catch { /* not a zone this browser knows */ }
    zoneClocks.set(zone, clock);
  }
  return zoneClocks.get(zone) ? zone : '';
}

/** How far ahead of UTC a time zone is at a moment, in milliseconds. */
function zoneOffset(t, zone) {
  const p = {};
  for (const x of zoneClocks.get(zone).formatToParts(new Date(t))) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}

/** The moment a clock in `zone` shows this date and time. */
function inZone(y, mo, d, h, mi, s, zone) {
  const wall = Date.UTC(y, mo, d, h, mi, s);
  const guess = wall - zoneOffset(wall, zone);
  return wall - zoneOffset(guess, zone);
}

/** A fixed offset from a name like "GMT -0600", "UTC+05:30" or "(UTC-06:00)", in minutes, or null. */
function fixedOffset(name) {
  const m = String(name).match(/^\(?(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\)?/i);
  if (!m || +m[2] > 14 || +(m[3] || 0) > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0));
}

/** "+0530" as minutes. */
const offsetMinutes = (v) => { const m = String(v || '').trim().match(/^([+-])(\d{2})(\d{2})$/); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : null; };

/** The day of the month that is the nth weekday `wd` (0 Sunday) of a month; a negative nth counts from its end. */
function nthWeekday(y, mo, nth, wd) {
  const days = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  if (nth > 0) return 1 + ((wd - new Date(Date.UTC(y, mo, 1)).getUTCDay() + 7) % 7) + 7 * (nth - 1);
  return days - ((new Date(Date.UTC(y, mo, days)).getUTCDay() - wd + 7) % 7) + 7 * (nth + 1);
}

/** One side of a VTIMEZONE (STANDARD or DAYLIGHT): its offset, and when each year it begins. */
function observance(props) {
  const to = offsetMinutes(props.TZOFFSETTO);
  const start = String(props.DTSTART || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  if (to == null || !start) return null;
  const rule = Object.fromEntries(String(props.RRULE || '').toUpperCase().split(';').map((p) => p.split('=')));
  const byDay = String(rule.BYDAY || '').match(/^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/);
  return {
    o: to, mo: rule.BYMONTH ? +rule.BYMONTH - 1 : +start[2] - 1, h: +start[4], mi: +start[5],
    ...(byDay ? { nth: Number(byDay[1] || 1), wd: DOW[byDay[2]] } : { day: +start[3] })
  };
}

/** The offset in minutes a zone made of VTIMEZONE rules has at a wall time. */
function rulesOffset(z, y, mo, d, h, mi) {
  if (!z.dst) return z.std.o;
  const at = (t) => Date.UTC(y, t.mo, t.day ?? nthWeekday(y, t.mo, t.nth, t.wd), t.h, t.mi);
  const wall = Date.UTC(y, mo, d, h, mi);
  const dstOn = at(z.dst), stdOn = at(z.std);
  const summer = dstOn < stdOn ? wall >= dstOn && wall < stdOn : wall >= dstOn || wall < stdOn;
  return summer ? z.dst.o : z.std.o;
}

/**
 * A calendar's TZID as a zone Cadence can place times in: UTC, a zone this
 * browser knows (directly, by its Windows or Outlook name, from the end of a
 * name like /mozilla.org/.../America/Chicago, or from its VTIMEZONE's
 * X-LIC-LOCATION), the VTIMEZONE's own rules, a fixed offset, or, when none
 * of those work, this device's own time with the name kept to report.
 * Plain data, so a repeating event can be stored with it.
 */
function resolveZone(tzid, vtz = {}) {
  const raw = String(tzid || '').replace(/^"|"$/g, '').trim();
  if (!raw) return { k: 'float' };
  if (/^(?:UTC|GMT|Z|Etc\/UTC|Etc\/GMT|Zulu|Universal)$/i.test(raw)) return { k: 'utc' };
  const lower = raw.toLowerCase();
  const def = vtz[raw];
  const named = ianaZone(def?.location) || ianaZone(raw) || ianaZone(WINDOWS_ZONES[lower])
    || ianaZone((DISPLAY_ZONES.find(([words]) => lower.includes(words)) || [])[1])
    || ianaZone((raw.match(/((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|US|Canada|Etc)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/) || [])[1]);
  if (named) return named === 'UTC' ? { k: 'utc' } : { k: 'iana', n: named };
  if (def?.std) return { k: 'rules', std: def.std, dst: def.dst || null };
  const fixed = fixedOffset(raw);
  if (fixed != null) return { k: 'fixed', o: fixed, unknown: /[a-z]{3}/i.test(raw.replace(/^\(?(UTC|GMT)/i, '')) ? raw : undefined };
  return { k: 'float', unknown: raw };
}

/** The moment (ms) a wall time [y, mo, d, h, mi, s] shows in a zone. */
function wallToInstant(z, [y, mo, d, h = 0, mi = 0, s = 0]) {
  if (z?.k === 'utc') return Date.UTC(y, mo, d, h, mi, s);
  if (z?.k === 'iana' && ianaZone(z.n)) return inZone(y, mo, d, h, mi, s, z.n);
  if (z?.k === 'fixed') return Date.UTC(y, mo, d, h, mi, s) - z.o * 60000;
  if (z?.k === 'rules') return Date.UTC(y, mo, d, h, mi, s) - rulesOffset(z, y, mo, d, h, mi) * 60000;
  return +new Date(y, mo, d, h, mi, s);
}

/** Reads a calendar file date: a whole day, a time in UTC (a Z), in a zone
    (TZID), or floating (this device's time). Returns its wall time, zone and
    whether it is all day, or null for a date that cannot exist (month 13,
    February 30, hour 99), so a broken line is skipped rather than shifted. */
function readDate(value, params, vtz) {
  const m = String(value).trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), Math.min(59, +(m[6] || 0))];
  if (mo > 11 || d < 1 || new Date(Date.UTC(y, mo, d)).getUTCDate() !== d || h > 23 || mi > 59 || +(m[6] || 0) > 60) return null;
  if (!m[4]) return { wall: [y, mo, d, 0, 0, 0], allDay: true, zone: { k: 'float' } };
  if (m[7]) return { wall: [y, mo, d, h, mi, s], allDay: false, zone: { k: 'utc' } };
  const tz = (params.match(/;TZID=("[^"]*"|[^;]*)/i) || [])[1] || '';
  return { wall: [y, mo, d, h, mi, s], allDay: false, zone: resolveZone(tz, vtz) };
}

/** A calendar file's text with its escapes undone: \, \; \\ and \n. */
const unescapeText = (v) => v.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

/** A DURATION (P1W, P1D, PT1H30M) as milliseconds and as whole days (for an
    all-day event), or null. A year at most: anything longer is a broken file. */
function parseDuration(v) {
  const m = String(v).trim().match(/^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m || m[0] === 'P' || m[0] === '+P') return null;
  const days = (+m[1] || 0) * 7 + (+m[2] || 0);
  const ms = days * 864e5 + (+m[3] || 0) * 3600e3 + (+m[4] || 0) * 60e3 + (+m[5] || 0) * 1e3;
  return ms <= 366 * 864e5 ? { ms, days } : null;
}

// Properties whose value is a date or a list of them: no colon can be part of
// the value, so the name ends at the last colon. That keeps a line whose TZID
// was written unquoted with colons in it ("(UTC-06:00) Central Time") instead
// of losing the whole event.
const DATE_PROPS = new Set(['DTSTART', 'DTEND', 'EXDATE', 'RDATE', 'RECURRENCE-ID', 'DUE']);

/** Where the name of a calendar line ends: the first colon outside quotes, or for a date line the last. */
function nameEnd(line) {
  const name = (line.match(/^[A-Za-z0-9-]+/) || [''])[0].toUpperCase();
  if (DATE_PROPS.has(name)) return line.lastIndexOf(':');
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ':' && !quoted) return i;
  }
  return -1;
}

const DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
// Rule parts Cadence does not expand. A rule with one of them blocks only its
// first time, and the file's notes say so.
const UNREAD_PARTS = ['BYWEEKNO', 'BYYEARDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND'];

/** An RRULE's parts, or { unsupported } for one Cadence cannot expand (hourly,
    or a part above), or null for none. Daily, weekly, monthly and yearly,
    with INTERVAL, COUNT, UNTIL, BYDAY (with "2TU" or "-1FR" for the second
    Tuesday or last Friday), BYMONTHDAY, BYMONTH, BYSETPOS and WKST. A COUNT
    or INTERVAL that makes no sense is ignored rather than trusted. */
function parseRule(rrule) {
  if (!rrule) return null;
  const r = {};
  for (const part of String(rrule).split(';')) {
    const [k, v] = part.split('=');
    if (k && v) r[k.trim().toUpperCase()] = v.trim().toUpperCase();
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.FREQ) || UNREAD_PARTS.some((p) => r[p])) return { unsupported: true };
  const interval = parseInt(r.INTERVAL, 10);
  const count = parseInt(r.COUNT, 10);
  const numbers = (v, lo, hi) => (v || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) >= lo && Math.abs(n) <= hi);
  const byDay = (r.BYDAY || '').split(',').map((x) => x.match(/^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/)).filter(Boolean)
    .map((m) => ({ nth: m[1] ? Number(m[1]) : 0, day: DOW[m[2]] }));
  const setPos = numbers(r.BYSETPOS, 1, 366);
  // BYSETPOS is read for months; on a yearly rule it is left unread (and said so).
  if (setPos.length && r.FREQ === 'YEARLY') return { unsupported: true };
  return {
    freq: r.FREQ,
    interval: interval >= 1 ? Math.min(interval, 1000) : 1,
    count: count >= 1 ? count : Infinity,
    until: (r.UNTIL || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/),
    byDay,
    byMonthDay: numbers(r.BYMONTHDAY, 1, 31),
    byMonth: numbers(r.BYMONTH, 1, 12).filter((n) => n > 0),
    setPos,
    weekStart: DOW[r.WKST] ?? 1
  };
}

// Wall dates, as midnight UTC on that calendar date, so stepping a day is
// always 24 hours and a weekday is the calendar's, whatever this device's zone.
const DAY_MS = 864e5;
const wallParts = (W) => { const x = new Date(W); return [x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()]; };
const wallKey = (W) => { const [y, m, d] = wallParts(W); return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
const wallMonthLength = (W) => { const [y, m] = wallParts(W); return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); };

/** Does wall date W fall on one of these month days? A negative one counts from the month's end (-1 is the last day). */
const onMonthDay = (W, days) => days.some((n) => (n > 0 ? wallParts(W)[2] === n : wallParts(W)[2] === wallMonthLength(W) + n + 1));

/** Is wall date W one of these weekdays, and the nth of them in `span` (the
    month, or the year when a yearly rule names no month)? nth 0 means every one. */
function onNthDay(W, rules, span) {
  const [y, m, d] = wallParts(W);
  const wd = new Date(W).getUTCDay();
  return rules.some(({ nth, day }) => {
    if (wd !== day) return false;
    if (!nth) return true;
    const first = span === 'year' ? Date.UTC(y, 0, 1) : Date.UTC(y, m, 1);
    const last = span === 'year' ? Date.UTC(y, 11, 31) : Date.UTC(y, m, wallMonthLength(W));
    const index = nth > 0 ? Math.floor(Math.round((W - first) / DAY_MS) / 7) + 1 : -(Math.floor(Math.round((last - W) / DAY_MS) / 7) + 1);
    return index === nth && d > 0;
  });
}

/** A busy item for one occurrence of a stored event (see readICS). */
function busyItem(s, start, end) {
  return {
    title: s.title || 'Busy',
    source: 'ics',
    allDay: !!s.allDay,
    uid: s.uid || '',
    url: s.url || '',
    description: s.description || '',
    transparent: !!s.transparent,
    ...(s.opaque ? { opaque: true } : {}),
    id: `ics_${s.uid || s.title || 'Busy'}_${start}`,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString()
  };
}

/**
 * One event read from a calendar file (readICS's series), as the busy items
 * it covers from `from` to `to` (milliseconds): once, or every time it
 * repeats, until its COUNT, its UNTIL or `to`, leaving out the times called
 * off (EXDATE) or changed (RECURRENCE-ID, kept as events of their own), and
 * adding its extra dates (RDATE). A rule Cadence cannot read gives the first
 * time only. Exported so an imported calendar file can be expanded again as
 * weeks pass, instead of running out where the import stopped.
 */
export function expandSeries(s, from, to, { limit = 400 } = {}) {
  const out = [];
  const z = s.zone || { k: 'float' };
  const [y0, mo0, d0, h, mi, sec] = s.start;
  const at = (W) => {
    const [y, m, d] = wallParts(W);
    if (s.allDay) return [+new Date(y, m, d), +new Date(y, m, d + (s.days || 1))];
    const t = wallToInstant(z, [y, m, d, h, mi, sec]);
    return [t, t + (s.durMs || 0)];
  };
  const skipAt = new Set(s.skip?.at || []);
  const skipOn = new Set(s.skip?.on || []);
  const calledOff = (W, start) => skipOn.has(wallKey(W)) || [...skipAt].some((x) => Math.abs(x - start) < 1000);
  const W0 = Date.UTC(y0, mo0, d0);
  const [start0] = at(W0);
  const rule = parseRule(s.rule);
  const seen = new Set();
  const add = (W, start, end) => {
    if (end <= from || start > to || seen.has(start) || calledOff(W, start)) return;
    seen.add(start);
    out.push(busyItem(s, start, end));
  };

  if (!rule || rule.unsupported) {
    add(W0, ...at(W0));
  } else {
    // UNTIL is the last moment the event may start, in its own zone; a date
    // alone means that whole day.
    let until = Infinity;
    if (rule.until) {
      const u = rule.until;
      const wall = [+u[1], +u[2] - 1, +u[3], u[4] ? +u[4] : 23, u[4] ? +u[5] : 59, u[4] ? +u[6] : 59];
      until = s.allDay ? +new Date(wall[0], wall[1], wall[2], 23, 59, 59) : u[7] ? Date.UTC(...wall) : wallToInstant(z, wall);
    }
    const firstWeek = W0 - ((new Date(W0).getUTCDay() - rule.weekStart + 7) % 7) * DAY_MS;
    const daysFrom = (W) => Math.round((W - W0) / DAY_MS);
    const monthsFrom = (W) => { const [y, m] = wallParts(W); return (y - y0) * 12 + m - mo0; };
    const weekly = rule.byDay.length ? rule.byDay.map((x) => x.day) : [new Date(W0).getUTCDay()];
    const monthSets = new Map();

    /** The days of W's month the rule's parts pick, before BYSETPOS. */
    const inMonth = (W) => {
      if (rule.byMonthDay.length) return onMonthDay(W, rule.byMonthDay) && (!rule.byDay.length || onNthDay(W, rule.byDay, 'month'));
      if (rule.byDay.length) return onNthDay(W, rule.byDay, 'month');
      return wallParts(W)[2] === d0;
    };
    /** With BYSETPOS: is W at one of the chosen places among the month's picked days? */
    const atSetPos = (W) => {
      const [y, m] = wallParts(W);
      const k = `${y}-${m}`;
      if (!monthSets.has(k)) {
        const picked = [];
        for (let x = Date.UTC(y, m, 1); wallParts(x)[1] === m; x += DAY_MS) if (inMonth(x)) picked.push(x);
        monthSets.set(k, new Set(rule.setPos.map((p) => picked[p > 0 ? p - 1 : picked.length + p]).filter((x) => x != null)));
      }
      return monthSets.get(k).has(W);
    };

    /** Does the rule put an occurrence on wall date W? */
    const repeatsOn = (W) => {
      const [y, m] = wallParts(W);
      if (rule.byMonth.length && !rule.byMonth.includes(m + 1)) return false;
      if (rule.freq === 'DAILY') {
        if (daysFrom(W) % rule.interval) return false;
        if (rule.byDay.length && !rule.byDay.some((x) => x.day === new Date(W).getUTCDay())) return false;
        return !rule.byMonthDay.length || onMonthDay(W, rule.byMonthDay);
      }
      if (rule.freq === 'WEEKLY') return weekly.includes(new Date(W).getUTCDay()) && Math.floor(Math.round((W - firstWeek) / DAY_MS) / 7) % rule.interval === 0;
      if (rule.freq === 'MONTHLY') {
        if (monthsFrom(W) % rule.interval) return false;
        return rule.setPos.length ? atSetPos(W) : inMonth(W);   // no 31st in a 30-day month: that month is skipped
      }
      // YEARLY
      if ((y - y0) % rule.interval) return false;
      if (!rule.byMonth.length && !rule.byMonthDay.length && rule.byDay.length) return onNthDay(W, rule.byDay, 'year');
      if (!rule.byMonth.length && m !== mo0) return false;
      if (rule.byMonthDay.length) return onMonthDay(W, rule.byMonthDay);
      if (rule.byDay.length) return onNthDay(W, rule.byDay, 'month');
      return wallParts(W)[2] === d0;                               // February 29 comes only in leap years
    };

    // With no COUNT, nothing that ended before `from` is kept, so the walk
    // can start just before it instead of at an event first set years ago.
    // Wall dates are never more than 14 hours from UTC ones.
    const day = (t) => Date.UTC(...wallParts(t));
    let W = rule.count === Infinity ? Math.max(W0, day(from - 3 * DAY_MS)) : W0;
    const stop = Math.min(to, until);
    const lastDay = Number.isFinite(stop) ? day(stop + 2 * DAY_MS) : W0 + 40000 * DAY_MS;
    let made = 0;
    for (let steps = 0; W <= lastDay && made < rule.count && steps < 40000; W += DAY_MS, steps++) {
      if (!repeatsOn(W)) continue;
      const [start, end] = at(W);
      if (start < start0) continue;                // a BYDAY earlier in the first week than the event itself
      if (start > until) break;
      made++;                                      // COUNT includes the times later called off
      if (start > to) break;
      add(W, start, end);
      if (out.length > limit) break;
    }
  }
  // Extra dates (RDATE), each read in its own zone.
  for (const r of s.rdates || []) {
    const W = Date.UTC(r.wall[0], r.wall[1], r.wall[2]);
    const start = s.allDay || r.allDay ? +new Date(r.wall[0], r.wall[1], r.wall[2]) : wallToInstant(r.zone, r.wall);
    add(W, start, s.allDay ? +new Date(r.wall[0], r.wall[1], r.wall[2] + (s.days || 1)) : start + (s.durMs || 0));
  }
  return out.sort((a, b) => new Date(a.start) - new Date(b.start));
}

/**
 * Reads a calendar file. Returns
 *   events   busy items from yesterday on: repeats up to `horizonDays` ahead,
 *            one-off events up to `singleHorizonDays` ahead (all of them unless
 *            set: a Canvas assignment months away is still an assignment)
 *   series   each repeating event as plain data, for expandSeries
 *   notes    what could not be read: { unsupported: [titles], zones: [TZIDs] }
 */
export function readICS(text, { horizonDays = 60, singleHorizonDays = Infinity } = {}) {
  const lines = unfold(String(text || '')).split('\n');
  const vtz = {};
  const records = [];
  const stack = [];
  let cur = null, tz = null, side = null;
  for (const line of lines) {
    const begin = line.match(/^BEGIN:([A-Z-]+)/i);
    if (begin) {
      const what = begin[1].toUpperCase();
      stack.push(what);
      if (what === 'VEVENT' && stack.length <= 2) cur = { props: {}, lists: { EXDATE: [], RDATE: [] } };
      else if (what === 'VTIMEZONE') tz = {};
      else if (tz && (what === 'STANDARD' || what === 'DAYLIGHT')) side = { what, props: {} };
      continue;
    }
    const end = line.match(/^END:([A-Z-]+)/i);
    if (end) {
      const what = end[1].toUpperCase();
      // Pop back to the matching BEGIN; a stray END changes nothing.
      const i = stack.lastIndexOf(what);
      if (i >= 0) stack.length = i;
      if (what === 'VEVENT' && cur) { records.push(cur); cur = null; }
      else if (what === 'VTIMEZONE' && tz) {
        if (tz.TZID) vtz[tz.TZID] = { location: tz.location || '', std: tz.std || null, dst: tz.dst || null };
        tz = null;
      } else if ((what === 'STANDARD' || what === 'DAYLIGHT') && side && tz) {
        const o = observance(side.props);
        // Several of one kind are history: the one starting last is the rule now.
        const key = what === 'STANDARD' ? 'std' : 'dst';
        if (o && (!tz[`${key}Start`] || String(side.props.DTSTART) > tz[`${key}Start`])) { tz[key] = o; tz[`${key}Start`] = String(side.props.DTSTART); }
        side = null;
      }
      continue;
    }
    const idx = nameEnd(line);
    if (idx < 0) continue;
    const rawKey = line.slice(0, idx);
    const value = line.slice(idx + 1).trim();
    const key = rawKey.split(';')[0].toUpperCase();
    const params = rawKey.slice(key.length);
    const top = stack[stack.length - 1];
    if (top === 'VEVENT' && cur) {
      // Only the event's own lines: an alarm (VALARM) inside it has its own.
      if (key === 'EXDATE' || key === 'RDATE') cur.lists[key].push({ value, params });
      else if (!(key in cur.props)) cur.props[key] = { value, params };
    } else if (top === 'VTIMEZONE' && tz) {
      if (key === 'TZID') tz.TZID = value.replace(/^"|"$/g, '');
      else if (key === 'X-LIC-LOCATION') tz.location = value;
    } else if (side && (top === 'STANDARD' || top === 'DAYLIGHT')) {
      side.props[key] = value;
    }
  }

  const now = Date.now();
  const recent = now - 24 * 3600e3;
  const horizon = +addDays(new Date(), horizonDays);
  const singleHorizon = Number.isFinite(singleHorizonDays) ? +addDays(new Date(), singleHorizonDays) : Infinity;
  const notes = { unsupported: [], zones: [] };
  const noteZone = (z) => { if (z?.unknown && !notes.zones.includes(z.unknown)) notes.zones.push(z.unknown); };

  /** A record as plain data: times on its own clock, how long, how it repeats. */
  const shape = (r) => {
    const p = (k) => r.props[k]?.value;
    const start = r.props.DTSTART && readDate(r.props.DTSTART.value, r.props.DTSTART.params, vtz);
    if (!start) return null;
    noteZone(start.zone);
    const end = r.props.DTEND && readDate(r.props.DTEND.value, r.props.DTEND.params, vtz);
    const dur = r.props.DURATION ? parseDuration(p('DURATION')) : null;
    const busyStatus = String(p('X-MICROSOFT-CDO-BUSYSTATUS') || '').toUpperCase();
    const transp = String(p('TRANSP') || '').toUpperCase();
    const s = {
      uid: p('UID') || '',
      title: unescapeText(p('SUMMARY') || '').replace(/\n/g, ' ') || 'Busy',
      url: (p('URL') || '').replace(/\\/g, ''),
      description: unescapeText(p('DESCRIPTION') || ''),
      allDay: start.allDay,
      // Free or busy, as the calendar says it: Outlook's busy status when it
      // gives one, else TRANSP. Only an explicit busy lets an all-day event
      // block a day (replanner.js blocksTime).
      transparent: busyStatus ? busyStatus === 'FREE' : transp === 'TRANSPARENT',
      opaque: busyStatus ? ['BUSY', 'OOF'].includes(busyStatus) : transp === 'OPAQUE',
      zone: start.zone,
      start: start.wall,
      rule: p('RRULE') || '',
      cancelled: String(p('STATUS') || '').toUpperCase() === 'CANCELLED'
    };
    if (s.allDay) {
      // How many days, counted on the calendar, so a day with a clock change
      // still ends at midnight.
      const days = end?.allDay ? Math.round((Date.UTC(...end.wall.slice(0, 3)) - Date.UTC(...start.wall.slice(0, 3))) / DAY_MS) : dur?.days;
      s.days = Math.max(1, days || 1);
    } else {
      // No end: a DURATION says how long; otherwise a timed event ends when it
      // starts (RFC 5545, 3.6.1).
      const t0 = wallToInstant(start.zone, start.wall);
      const t1 = end ? (end.allDay ? +new Date(...end.wall.slice(0, 3)) : wallToInstant(end.zone, end.wall)) : null;
      s.durMs = Math.max(0, t1 != null ? t1 - t0 : dur ? dur.ms : 0);
      if (end) noteZone(end.zone);
    }
    const dates = (list) => list.flatMap(({ value, params }) => value.split(',').map((v) => readDate(v.split('/')[0], params, vtz)).filter(Boolean));
    s.exdates = dates(r.lists.EXDATE);
    s.rdates = dates(r.lists.RDATE);
    s.recurrenceId = r.props['RECURRENCE-ID'] ? readDate(r.props['RECURRENCE-ID'].value, r.props['RECURRENCE-ID'].params, vtz) : null;
    return s;
  };
  const shaped = records.map(shape).filter(Boolean);

  // A changed or called-off single time (RECURRENCE-ID) belongs to its
  // repeating event: that time is left out of the repeats, and the changed
  // one (unless called off) is an event of its own.
  const changed = new Map();
  for (const s of shaped) if (s.recurrenceId && s.uid) (changed.get(s.uid) || changed.set(s.uid, []).get(s.uid)).push(s);

  const skipOf = (s) => {
    const at = [], on = [];
    for (const x of [...s.exdates, ...(changed.get(s.uid) || []).map((c) => c.recurrenceId)]) {
      if (x.allDay) on.push(`${x.wall[0]}-${String(x.wall[1] + 1).padStart(2, '0')}-${String(x.wall[2]).padStart(2, '0')}`);
      else at.push(wallToInstant(x.zone, x.wall));
    }
    return { at, on };
  };

  const events = [];
  const series = [];
  const masters = new Set(shaped.filter((s) => !s.recurrenceId && s.rule).map((s) => s.uid).filter(Boolean));
  for (const s of shaped) {
    if (s.cancelled) continue;
    // A changed time whose repeating event is in this file is placed below,
    // and so is the repeating event; one on its own is an ordinary event.
    if (s.recurrenceId && masters.has(s.uid)) { events.push(...expandSeries({ ...s, rule: '', rdates: [] }, recent, singleHorizon)); continue; }
    const stored = {
      uid: s.uid, title: s.title, url: s.url, description: s.description, allDay: s.allDay,
      transparent: s.transparent, opaque: s.opaque, zone: s.zone, start: s.start,
      ...(s.allDay ? { days: s.days } : { durMs: s.durMs }),
      // A changed time on its own (its repeating event is not in this file) is
      // just an event: it leaves out nothing, least of all itself.
      rule: s.recurrenceId ? '' : s.rule, rdates: s.recurrenceId ? [] : s.rdates, skip: s.recurrenceId ? { at: [], on: [] } : skipOf(s)
    };
    const rule = parseRule(stored.rule);
    if (rule?.unsupported && !notes.unsupported.includes(s.title)) notes.unsupported.push(s.title);
    const repeats = !!stored.rule || stored.rdates.length > 0;
    events.push(...expandSeries(stored, recent, repeats ? horizon : singleHorizon));
    if (repeats && rule && !rule.unsupported) series.push(stored);
  }
  return { events: events.sort((a, b) => new Date(a.start) - new Date(b.start)), series, notes };
}

/**
 * Parse an .ics file into busy blocks (see readICS): events from yesterday to
 * `horizonDays` ahead.
 */
export function parseICS(text, { horizonDays = 60 } = {}) {
  return readICS(text, { horizonDays }).events;
}

/** What a calendar file had that Cadence could not read, in a sentence, or ''. */
export function icsNotes(notes) {
  const out = [];
  const n = notes?.unsupported?.length || 0;
  const z = notes?.zones?.length || 0;
  if (n) out.push(`${n === 1 ? `"${notes.unsupported[0]}" repeats` : `${n} events repeat`} in a way Cadence cannot read yet, so only the first time is on your plan.`);
  if (z) out.push(`${z === 1 ? `The time zone "${notes.zones[0]}" is` : `${z} time zones are`} not one Cadence knows, so ${z === 1 ? 'its' : 'their'} times are read as this computer's.`);
  return out.join(' ');
}

// ------------------------------------------------------------ activities

/**
 * Recurring activities ("Soccer, Tue & Thu, 4–6pm") become concrete busy
 * blocks for the planning window. Stored as a rule so the student sets it once.
 * @param {{id,title,days:number[],start:string,end:string}[]} activities
 */
export function expandActivities(activities = [], from = new Date(), days = 21) {
  const out = [];
  // One activity with a broken time (a missing end, "7pm" for 19:00) is left
  // out, rather than stopping every plan from being made.
  const usable = (activities || []).filter((a) => a && Array.isArray(a.days) && clockTime(a.start) && clockTime(a.end));
  for (let i = -1; i <= days; i++) {
    const day = addDays(startOfDay(from), i);
    for (const a of usable) {
      if (!a.days.includes(day.getDay())) continue;
      if (a.skip?.[dateKey(day)]) continue;                // "practice is cancelled today"
      const [start, end] = spanOn(day, clockTime(a.start), clockTime(a.end));
      out.push({ id: `act_${a.id}_${dateKey(day)}`, title: a.title, start: start.toISOString(), end: end.toISOString(), source: 'activity' });
    }
  }
  return out;
}
