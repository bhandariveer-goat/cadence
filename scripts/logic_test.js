// Unit and subsystem tests for the planner's logic that had few or none:
// reading dates out of a sentence (src/lib/parse.js), the date helpers
// (src/lib/util.js), free time and calendar files (src/lib/calendar.js),
// Canvas feeds (src/lib/sources/canvasFeed.js), Canvas tasks read inside
// Canvas (src/lib/canvas.js), time estimates
// (src/lib/estimator.js), and writing the plan to Google Calendar
// (src/lib/sources/googleCalendar.js) against a stand-in Google.
//
// Black-box cases come from what each function promises; white-box cases
// from reading the code (the edges of each branch); adversarial cases from
// what a hostile or broken calendar, sentence or server could send. Cases
// marked "Regression" failed before the fix that came with them.
if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) { document.body.textContent = 'This page runs only on a local dev server.'; throw new Error('Not a local dev server'); }
const out = document.getElementById('out');
out.textContent = '';
const results = [];
const log = (s) => { out.textContent += `${s}\n`; };
async function test(name, fn) {
  try { await fn(); results.push({ name, ok: true }); log(`  ok    ${name}`); }
  catch (e) { results.push({ name, ok: false, why: String(e?.message || e) }); log(`  FAIL  ${name}: ${e?.message || e}`); }
}
const eq = (a, b, what = '') => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what} expected ${y}, got ${x}`); };
const ok = (v, what = 'expected true') => { if (!v) throw new Error(what); };

const U = await import('/src/lib/util.js');
const { parseDate, parseAssignmentText } = await import('/src/lib/parse.js');
const { freeSlots, freeMinutesBetween, parseICS, readICS, expandSeries, icsNotes, expandActivities } = await import('/src/lib/calendar.js');
const CF = await import('/src/lib/sources/canvasFeed.js');
const E = await import('/src/lib/estimator.js');
const G = await import('/src/lib/sources/googleCalendar.js');
const { sanitizeOutline, checkAssignment, OUTLINE_LIMITS } = await import('/src/lib/outline.js');

// The homepage example's own moment: Monday, February 9 2026, 3:15pm.
const NOW = new Date(2026, 1, 9, 15, 15);
const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const due = (text, now = NOW) => { const r = parseDate(text, now); return r ? local(r.date) : null; };

// ============================================================ util.js
log('Date and text helpers (src/lib/util.js)');
await test('minutes read as a person would say them', () => {
  eq([0, 45, 59, 60, 90, 119.6, 600].map(U.fmtMinutes), ['0m', '45m', '59m', '1h', '1h 30m', '2h', '10h']);
});
await test('clock times read as a person would say them', () => {
  eq(['23:59', '00:00', '24:00', '12:00', '12:30', '09:05', '13:00', '0:30'].map(U.fmtClock),
    ['midnight', 'midnight', 'midnight', 'noon', '12:30pm', '9:05am', '1pm', '12:30am']);
});
await test('escapes every character that could start markup', () => {
  eq(U.escapeHtml(`<img src=x onerror="a('&')">`), '&lt;img src=x onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;');
  eq(U.escapeHtml(null), '');
  eq(U.escapeHtml(undefined), '');
  eq(U.escapeHtml(0), '0');
});
await test('overlap is zero for touching or separate times, and the shared part otherwise', () => {
  eq(U.overlap(0, 10, 10, 20), 0);
  eq(U.overlap(0, 10, 20, 30), 0);
  eq(U.overlap(0, 10, 5, 30), 5);
  eq(U.overlap(0, 30, 5, 10), 5);
  eq(U.overlap(new Date(0), new Date(10), new Date(2), new Date(4)), 2);
});
await test('a day later is the same clock time, even across a daylight-saving change', () => {
  for (const d of [new Date(2026, 2, 7, 16, 0), new Date(2026, 9, 31, 16, 0), new Date(2026, 11, 31, 23, 30)]) {
    const next = U.addDays(d, 1);
    eq([next.getHours(), next.getMinutes()], [d.getHours(), d.getMinutes()], local(d));
  }
  eq(U.dateKey(U.addDays(new Date(2026, 11, 31, 12), 1)), '2027-01-01');
  eq(U.dateKey(U.addDays(new Date(2028, 1, 28, 12), 1)), '2028-02-29');
});
await test('startOfDay, atTime and clamp', () => {
  eq(local(U.startOfDay(NOW)), '2026-02-09 00:00');
  eq(local(U.atTime(NOW, '16:30')), '2026-02-09 16:30');
  eq(local(U.atTime(NOW, '7')), '2026-02-09 07:00');
  eq([U.clamp(5, 0, 10), U.clamp(-1, 0, 10), U.clamp(11, 0, 10)], [5, 0, 10]);
});

// ============================================================ parse.js
log('\nReading a due date out of a sentence (src/lib/parse.js)');
for (const [text, want] of [
  ['due today', '2026-02-09 23:59'],
  ['tomorrow by 3', '2026-02-10 15:00'],
  ['tomorrow at 9', '2026-02-10 09:00'],
  ['tomorrow at 5:30pm', '2026-02-10 17:30'],
  ['tomorrow at 12am', '2026-02-10 00:00'],
  ['tomorrow at noon', '2026-02-10 12:00'],
  ['friday', '2026-02-13 23:59'],
  ['monday, said on a Monday, is next week', '2026-02-16 23:59'],
  ['next friday', '2026-02-20 23:59'],
  ['in 3 days', '2026-02-12 23:59'],
  ['in two weeks', '2026-02-23 23:59'],
  ['in a week', '2026-02-16 23:59'],
  ['mar 3', '2026-03-03 23:59'],
  ['March 3rd', '2026-03-03 23:59'],
  ['Sept 9', '2026-09-09 23:59'],
  ['September 9', '2026-09-09 23:59'],
  ['dec. 1', '2026-12-01 23:59'],
  ['jan 5, already past this year, is next year', '2027-01-05 23:59'],
  ['2/14', '2026-02-14 23:59'],
  ['2/1, already past, is next year', '2027-02-01 23:59'],
  ['2/29/28', '2028-02-29 23:59'],
  ['end of the week', '2026-02-13 23:59'],
  ['next week', '2026-02-16 23:59']
]) await test(`"${text}"`, () => eq(due(text), want));

// Regression: a word that only starts like a month ("novel", "decide",
// "junior") followed by a number was read as a date in that month.
for (const text of ['read novel 2 chapters', 'decide 3 topics', 'junior 4 essay', 'mayor 2 speech', 'octopus 8 legs', 'augment 3 matrices'])
  await test(`Regression: no due date in "${text}"`, () => eq(due(text), null));
// Regression: impossible dates rolled over into real ones (2/30 became March 2).
for (const text of ['2/30', '4/31', '13/5', '0/5', '2/29/27', 'scored 45/50'])
  await test(`Regression: no due date in "${text}"`, () => eq(due(text), null));
// Regression: an impossible clock time moved the due date to the next day.
await test('Regression: an impossible time is ignored, not rolled into tomorrow', () => {
  eq(due('today at 25'), '2026-02-09 23:59');
  eq(due('today at 7:75'), '2026-02-09 23:59');
});
await test('nothing that looks like a date is nothing', () => {
  eq(due(''), null);
  eq(due('lab report'), null);
});

await test('reads a whole spoken assignment', () => {
  const r = parseAssignmentText('AP Bio: cell respiration lab report, due next Friday, worth 50 points, should take about two hours', { now: NOW });
  eq(r.courseName, 'AP Bio');
  eq(r.title, 'Cell respiration lab report');
  eq(r.points, 50);
  eq(r.estimateMin, 120);
  eq(local(new Date(r.due)), '2026-02-20 23:59');
});
await test('matches a course spelled differently out loud', () => {
  const r = parseAssignmentText('Design and Engineering prototype sketch due friday', { now: NOW, courses: [{ id: 'c9', name: 'Design & Engineering' }] });
  eq(r.courseId, 'c9');
});
await test('reads effort in hours, half hours and minutes', () => {
  eq(parseAssignmentText('math set takes 1.5 hours', { now: NOW }).estimateMin, 90);
  eq(parseAssignmentText('math set takes an hour and a half', { now: NOW }).estimateMin, 90);
  eq(parseAssignmentText('math set about 45 minutes', { now: NOW }).estimateMin, 45);
});
await test('Regression: reads an effort of three-digit minutes', () => {
  eq(parseAssignmentText('history reading, about 120 minutes', { now: NOW }).estimateMin, 120);
});
await test('survives empty, odd and hostile text', () => {
  for (const raw of ['', null, undefined, '   ', ':::', 'due', '<script>alert(1)</script> due friday', '((((((((((']) {
    const r = parseAssignmentText(raw, { now: NOW, courses: [{ id: 'x', name: 'C++ (Honors) [2]' }, { id: 'y', name: '' }] });
    ok(typeof r.title === 'string', `title for ${raw}`);
  }
});
await test('a very long sentence is read quickly (no runaway pattern)', () => {
  const started = performance.now();
  parseAssignmentText(`${'about '.repeat(3000)}for ${'Word '.repeat(3000)}: x due ${'1'.repeat(5000)}`, { now: NOW });
  parseDate(`${'next '.repeat(20000)}friday`, NOW);
  ok(performance.now() - started < 1500, `took ${Math.round(performance.now() - started)} ms`);
});

// ============================================================ calendar.js
log('\nFree time and calendar files (src/lib/calendar.js)');
const at = (h, m = 0, day = 9) => new Date(2026, 1, day, h, m);
const spans = (slots) => slots.map((s) => `${local(s.start).slice(11)}-${local(s.end).slice(11)}`);
const MON = { 1: [{ start: '15:00', end: '18:00' }] };

await test('free time is the window minus what is busy', () => {
  eq(spans(freeSlots(at(0), at(23, 59), MON, [{ start: at(16), end: at(17) }])), ['15:00-16:00', '17:00-18:00']);
});
await test('busy time touching the window edges leaves the rest', () => {
  eq(spans(freeSlots(at(0), at(23, 59), MON, [{ start: at(14), end: at(15) }, { start: at(18), end: at(19) }])), ['15:00-18:00']);
});
await test('a gap shorter than the shortest session is dropped', () => {
  eq(spans(freeSlots(at(0), at(23, 59), MON, [{ start: at(15, 10), end: at(18) }])), []);
  eq(spans(freeSlots(at(0), at(23, 59), MON, [{ start: at(15, 20), end: at(18) }])), ['15:00-15:20']);
});
await test('starting part-way through a window snaps to the next quarter hour', () => {
  eq(spans(freeSlots(at(15, 21), at(23, 59), MON, [])), ['15:30-18:00']);
});
await test('a window that crosses midnight runs into the next day', () => {
  const s = freeSlots(at(0), at(23, 59, 10), { 1: [{ start: '22:00', end: '01:00' }] }, []);
  eq(s.map((x) => `${local(x.start)}-${local(x.end)}`), ['2026-02-09 22:00-2026-02-10 01:00']);
});
await test('a busy block bigger than the window leaves nothing', () => {
  eq(freeSlots(at(0), at(23, 59), MON, [{ start: at(8), end: at(22) }]), []);
});
await test('free minutes are capped by the evening\'s homework capacity', () => {
  eq(freeMinutesBetween(at(0), at(23, 59), MON, [], { dailyCapacityMin: 120 }), 120);
  eq(freeMinutesBetween(at(0), at(23, 59), MON, [], { dailyCapacityMin: 500 }), 180);
  eq(freeMinutesBetween(at(10), at(9), MON, []), 0);
});
await test('activities become busy blocks on their days, minus skipped days', () => {
  const soccer = { id: 's', title: 'Soccer', days: [2, 4], start: '16:00', end: '18:00' };
  eq(expandActivities([soccer], NOW, 7).map((b) => local(new Date(b.start))), ['2026-02-10 16:00', '2026-02-12 16:00']);
  eq(expandActivities([{ ...soccer, skip: { '2026-02-12': true } }], NOW, 7).length, 1);
  const late = expandActivities([{ id: 'l', title: 'Shift', days: [1], start: '22:00', end: '01:00' }], NOW, 0);
  eq(late.map((b) => `${local(new Date(b.start))}-${local(new Date(b.end))}`), ['2026-02-09 22:00-2026-02-10 01:00']);
});

// Calendar files are dated from today, since parseICS keeps nothing already over.
const pad = (n, w = 2) => String(n).padStart(w, '0');
const icsDay = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const icsLocal = (d) => `${icsDay(d)}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const ical = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.map((e) => `BEGIN:VEVENT\r\n${e.join('\r\n')}\r\nEND:VEVENT\r\n`).join('')}END:VCALENDAR\r\n`;
const today = U.startOfDay(new Date());
const inDays = (n, h = 9, m = 0) => { const d = U.addDays(today, n); d.setHours(h, m, 0, 0); return d; };
// The next Monday at least a day away, 9 to 10am.
const mon = inDays(((1 - today.getDay() + 7) % 7) || 7);
const monEnd = new Date(+mon + 3600e3);
const starts = (evs) => evs.map((e) => U.dateKey(new Date(e.start)));
const keyIn = (n) => U.dateKey(U.addDays(mon, n));

await test('reads a single event', () => {
  const evs = parseICS(ical([`UID:a1`, `SUMMARY:Dentist`, `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`]));
  eq(evs.length, 1);
  eq([evs[0].title, evs[0].start, evs[0].end], ['Dentist', mon.toISOString(), monEnd.toISOString()]);
});
await test('reads a UTC time as UTC', () => {
  const evs = parseICS(ical(['SUMMARY:Call', 'DTSTART:20300115T170000Z', 'DTEND:20300115T180000Z']), { horizonDays: 4000 });
  eq(evs[0].start, '2030-01-15T17:00:00.000Z');
});
await test('joins folded lines', () => {
  const evs = parseICS(ical(['SUMMARY:Biology lab', '  report draft', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`]));
  eq(evs[0].title, 'Biology lab report draft');
});
await test('Regression: undoes every escape in text (\\; \\, \\\\ and \\n)', () => {
  const evs = parseICS(ical(['SUMMARY:Lab\\, part 1\\; read ch. 3 \\\\ 4', 'LOCATION:Room 2\\; B', 'DESCRIPTION:Bring:\\nGoggles\\, notebook', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`]));
  eq(evs[0].title, 'Lab, part 1; read ch. 3 \\ 4');
  eq(evs[0].description, 'Bring:\nGoggles, notebook');
});
await test('Regression: an event with no end time still counts (a timed one ends when it starts)', () => {
  const evs = parseICS(ical(['SUMMARY:Essay due', `DTSTART:${icsLocal(mon)}`]));
  eq(evs.length, 1);
  eq(evs[0].end, evs[0].start);
});
await test('Regression: an all-day event with no end lasts the day', () => {
  const evs = parseICS(ical(['SUMMARY:No school', `DTSTART;VALUE=DATE:${icsDay(mon)}`]));
  eq(evs.length, 1);
  eq(evs[0].allDay, true);
  eq((new Date(evs[0].end) - new Date(evs[0].start)) / 3600e3 >= 23, true);
});
await test('Regression: an event given a DURATION instead of an end lasts that long', () => {
  const evs = parseICS(ical(['SUMMARY:Tutoring', `DTSTART:${icsLocal(mon)}`, 'DURATION:PT1H30M']));
  eq(evs.length, 1);
  eq((new Date(evs[0].end) - new Date(evs[0].start)) / 60000, 90);
});
await test('Regression: a time in a named time zone is read in that zone', () => {
  const evs = parseICS(ical(
    ['UID:w', 'SUMMARY:Winter', 'DTSTART;TZID=America/New_York:20300115T090000', 'DTEND;TZID=America/New_York:20300115T100000'],
    ['UID:s', 'SUMMARY:Summer', 'DTSTART;TZID="America/Los_Angeles":20300715T090000', 'DTEND;TZID="America/Los_Angeles":20300715T100000'],
    ['UID:o', 'SUMMARY:Outlook', 'DTSTART;TZID=Eastern Standard Time:20300115T090000', 'DTEND;TZID=Eastern Standard Time:20300115T100000']
  ), { horizonDays: 4000 });
  eq(Object.fromEntries(evs.map((e) => [e.title, e.start])), { Winter: '2030-01-15T14:00:00.000Z', Outlook: '2030-01-15T14:00:00.000Z', Summer: '2030-07-15T16:00:00.000Z' });
});
await test('an unknown time zone falls back to this device\'s time', () => {
  const evs = parseICS(ical(['SUMMARY:X', `DTSTART;TZID=Mars/Olympus:${icsLocal(mon)}`, `DTEND;TZID=Mars/Olympus:${icsLocal(monEnd)}`]));
  eq(evs[0].start, mon.toISOString());
});
await test('a weekly class repeats on its days until the horizon', () => {
  const evs = parseICS(ical(['UID:c', 'SUMMARY:Chem', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE']), { horizonDays: 13 + ((mon - today) / 864e5) });
  eq(starts(evs), [keyIn(0), keyIn(2), keyIn(7), keyIn(9)]);
  ok(evs.every((e) => new Date(e.start).getHours() === 9), 'kept the class time');
});
await test('Regression: COUNT stops a repeating event after that many', () => {
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=WEEKLY;COUNT=3']))), [keyIn(0), keyIn(7), keyIn(14)]);
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=DAILY;COUNT=3']))), [keyIn(0), keyIn(1), keyIn(2)]);
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=4']))), [keyIn(0), keyIn(2), keyIn(4), keyIn(7)]);
});
await test('Regression: INTERVAL=2 is every other week, not every week', () => {
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3']))), [keyIn(0), keyIn(14), keyIn(28)]);
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=DAILY;INTERVAL=3;COUNT=3']))), [keyIn(0), keyIn(3), keyIn(6)]);
});
await test('Regression: the UNTIL day itself is included', () => {
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, `RRULE:FREQ=WEEKLY;UNTIL=${icsDay(U.addDays(mon, 14))}`]))), [keyIn(0), keyIn(7), keyIn(14)]);
  const until = new Date(+U.addDays(mon, 14) + 3600e3);
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, `RRULE:FREQ=WEEKLY;UNTIL=${until.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`]))), [keyIn(0), keyIn(7), keyIn(14)]);
});
await test('Regression: a cancelled class (EXDATE) is not busy', () => {
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=WEEKLY;COUNT=3', `EXDATE:${icsLocal(U.addDays(mon, 7))}`]))), [keyIn(0), keyIn(14)]);
  eq(starts(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=DAILY;COUNT=4', `EXDATE:${icsLocal(U.addDays(mon, 1))},${icsLocal(U.addDays(mon, 2))}`]))), [keyIn(0), keyIn(3)]);
  eq(starts(parseICS(ical([`DTSTART;VALUE=DATE:${icsDay(mon)}`, `DTEND;VALUE=DATE:${icsDay(U.addDays(mon, 1))}`, 'RRULE:FREQ=WEEKLY;COUNT=2', `EXDATE;VALUE=DATE:${icsDay(U.addDays(mon, 7))}`]))), [keyIn(0)]);
});
// Monthly and yearly repeats. Dates are worked out for next year, so the
// expected weekdays are computed here, not written down.
const Y = today.getFullYear() + 1;
const leap = [Y, Y + 1, Y + 2, Y + 3].find((y) => new Date(y, 1, 29).getDate() === 29);
const dayOf = (y, m, d, h = 9) => new Date(y, m, d, h, 0, 0);
const nthWeekday = (y, m, n, dow) => {
  if (n > 0) { const d = new Date(y, m, 1); while (d.getDay() !== dow) d.setDate(d.getDate() + 1); d.setDate(d.getDate() + 7 * (n - 1)); return d; }
  const d = new Date(y, m + 1, 0); while (d.getDay() !== dow) d.setDate(d.getDate() - 1); return d;
};
const repeats = (start, rule, { days = 3000, allDay = false } = {}) => starts(parseICS(ical(allDay
  ? [`DTSTART;VALUE=DATE:${icsDay(start)}`, `RRULE:${rule}`]
  : [`DTSTART:${icsLocal(start)}`, `DTEND:${icsLocal(new Date(+start + 3600e3))}`, `RRULE:${rule}`]), { horizonDays: days }));
const keys = (...ds) => ds.map((d) => U.dateKey(d));

await test('Regression: a monthly event repeats on the same day each month', () => {
  eq(repeats(dayOf(Y, 0, 15), 'FREQ=MONTHLY;COUNT=3'), keys(dayOf(Y, 0, 15), dayOf(Y, 1, 15), dayOf(Y, 2, 15)));
});
await test('Regression: a monthly event on the 31st skips months without one', () => {
  eq(repeats(dayOf(Y, 0, 31), 'FREQ=MONTHLY;COUNT=3'), keys(dayOf(Y, 0, 31), dayOf(Y, 2, 31), dayOf(Y, 4, 31)));
});
await test('Regression: every other month', () => {
  eq(repeats(dayOf(Y, 0, 15), 'FREQ=MONTHLY;INTERVAL=2;COUNT=3'), keys(dayOf(Y, 0, 15), dayOf(Y, 2, 15), dayOf(Y, 4, 15)));
});
await test('Regression: the second Tuesday and the last Friday of each month', () => {
  const tue = (m) => nthWeekday(Y, m, 2, 2);
  eq(repeats(tue(0), 'FREQ=MONTHLY;BYDAY=2TU;COUNT=3'), keys(tue(0), tue(1), tue(2)));
  const fri = (m) => nthWeekday(Y, m, -1, 5);
  eq(repeats(fri(0), 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=3'), keys(fri(0), fri(1), fri(2)));
});
await test('Regression: the last day of each month (BYMONTHDAY=-1)', () => {
  const last = (m) => new Date(Y, m + 1, 0, 9);
  eq(repeats(last(0), 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'), keys(last(0), last(1), last(2)));
});
await test('Regression: a birthday repeats every year', () => {
  eq(repeats(dayOf(Y, 2, 10), 'FREQ=YEARLY;COUNT=2', { allDay: true }), keys(dayOf(Y, 2, 10), dayOf(Y + 1, 2, 10)));
});
await test('Regression: February 29 comes back only in leap years', () => {
  eq(repeats(dayOf(leap, 1, 29), 'FREQ=YEARLY;COUNT=2'), keys(dayOf(leap, 1, 29), dayOf(leap + 4, 1, 29)));
});
await test('Regression: the fourth Thursday of November, every year', () => {
  const thanks = (y) => nthWeekday(y, 10, 4, 4);
  eq(repeats(thanks(Y), 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=2'), keys(thanks(Y), thanks(Y + 1)));
});
await test('a monthly event set years ago shows only what is coming, quickly', () => {
  const old = new Date(today.getFullYear() - 30, today.getMonth(), 1, 9);
  const started = performance.now();
  const got = parseICS(ical([`DTSTART:${icsLocal(old)}`, `DTEND:${icsLocal(new Date(+old + 3600e3))}`, 'RRULE:FREQ=MONTHLY']), { horizonDays: 100 });
  ok(performance.now() - started < 200, `took ${Math.round(performance.now() - started)} ms`);
  ok(got.length >= 3 && got.length <= 4, `${got.length} events`);
  ok(got.every((e) => new Date(e.start).getDate() === 1 && new Date(e.end) > new Date(Date.now() - 2 * 864e5)), 'wrong days');
});
await test('a rule Cadence cannot read (hourly) is read as happening once', () => {
  eq(parseICS(ical([`DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=HOURLY;COUNT=5'])).length, 1);
});
await test('leaves out what is already over', () => {
  const past = inDays(-3);
  eq(parseICS(ical([`DTSTART:${icsLocal(past)}`, `DTEND:${icsLocal(new Date(+past + 3600e3))}`])).length, 0);
});
await test('survives broken and hostile calendar files', () => {
  for (const text of ['', 'not a calendar', 'BEGIN:VEVENT\nSUMMARY:x', 'BEGIN:VEVENT\nDTSTART:garbage\nEND:VEVENT', 'BEGIN:VEVENT\nDTSTART:20301301T999999\nEND:VEVENT', 'BEGIN:VEVENT\nDTSTART:20300101T090000\nRRULE:FREQ=WEEKLY;INTERVAL=0;COUNT=-5\nEND:VEVENT', 'BEGIN:VEVENT\nDTSTART:20300101T090000\nDURATION:P99999999W\nEND:VEVENT']) {
    const evs = parseICS(text, { horizonDays: 4000 });
    ok(Array.isArray(evs), JSON.stringify(text));
    ok(evs.every((e) => !Number.isNaN(Date.parse(e.start)) && !Number.isNaN(Date.parse(e.end))), `an invalid date from ${JSON.stringify(text)}`);
  }
});
await test('a daily event from ten years ago is expanded quickly and capped', () => {
  const old = U.addDays(today, -3650); old.setHours(9);
  const started = performance.now();
  const evs = parseICS(ical([`DTSTART:${icsLocal(old)}`, `DTEND:${icsLocal(new Date(+old + 3600e3))}`, 'RRULE:FREQ=DAILY']), { horizonDays: 2000 });
  ok(evs.length > 0 && evs.length <= 401, `${evs.length} events`);
  ok(evs.every((e) => new Date(e.start) > new Date(Date.now() - 2 * 864e5)), 'kept past days');
  ok(performance.now() - started < 1000, `took ${Math.round(performance.now() - started)} ms`);
});

// Regression: repeats were worked out on this computer's clock, not the
// calendar's, and several parts of a calendar file were not read at all. These
// check real moments (UTC), so they hold in any time zone the tests run in.
const utc = (text, days = 4000) => parseICS(text, { horizonDays: days }).map((e) => e.start.slice(0, 16));
const vevent = (...lines) => ical(lines);
await test('Regression: a weekly class in another zone stays on its own weekday and clock, through its daylight-saving change', () => {
  eq(utc(vevent('UID:la', 'SUMMARY:Lab', 'DTSTART;TZID=America/Los_Angeles:20270301T213000', 'DTEND;TZID=America/Los_Angeles:20270301T223000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4')),
    ['2027-03-02T05:30', '2027-03-09T05:30', '2027-03-16T04:30', '2027-03-23T04:30']);
  eq(utc(vevent('UID:ld', 'SUMMARY:Call', 'DTSTART;TZID=Europe/London:20270318T160000', 'DTEND;TZID=Europe/London:20270318T170000', 'RRULE:FREQ=WEEKLY;COUNT=3')),
    ['2027-03-18T16:00', '2027-03-25T16:00', '2027-04-01T15:00']);
});
await test('Regression: a repeat set in UTC repeats on its UTC weekday', () => {
  eq(utc(vevent('UID:u', 'SUMMARY:Sync', 'DTSTART:20270107T013000Z', 'DTEND:20270107T023000Z', 'RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=3')),
    ['2027-01-07T01:30', '2027-01-14T01:30', '2027-01-21T01:30']);
});
await test('Regression: a time called off in another zone (EXDATE with TZID) is left out', () => {
  eq(utc(vevent('UID:ch', 'SUMMARY:Club', 'DTSTART;TZID=America/Chicago:20270104T160000', 'DTEND;TZID=America/Chicago:20270104T170000', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=America/Chicago:20270111T160000')),
    ['2027-01-04T22:00', '2027-01-18T22:00']);
});
await test('Regression: UNTIL without a Z is read on the event\'s own clock', () => {
  eq(utc(vevent('UID:un', 'SUMMARY:Tutor', 'DTSTART;TZID=America/Los_Angeles:20270104T160000', 'DTEND;TZID=America/Los_Angeles:20270104T170000', 'RRULE:FREQ=WEEKLY;UNTIL=20270118T160000')).length, 3);
});
const master = ['UID:m1', 'SUMMARY:Practice', 'DTSTART;TZID=America/New_York:20270104T160000', 'DTEND;TZID=America/New_York:20270104T170000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4'];
await test('Regression: a moved time of a repeating event replaces that time instead of adding one', () => {
  const evs = parseICS(ical(master, ['UID:m1', 'RECURRENCE-ID;TZID=America/New_York:20270111T160000', 'SUMMARY:Practice (moved)', 'DTSTART;TZID=America/New_York:20270112T180000', 'DTEND;TZID=America/New_York:20270112T190000']), { horizonDays: 4000 });
  eq(evs.map((e) => [e.start.slice(0, 16), e.title]), [['2027-01-04T21:00', 'Practice'], ['2027-01-12T23:00', 'Practice (moved)'], ['2027-01-18T21:00', 'Practice'], ['2027-01-25T21:00', 'Practice']]);
});
await test('Regression: a renamed time keeps one event, not two with the same id', () => {
  const evs = parseICS(ical(master, ['UID:m1', 'RECURRENCE-ID;TZID=America/New_York:20270111T160000', 'SUMMARY:Scrimmage', 'DTSTART;TZID=America/New_York:20270111T160000', 'DTEND;TZID=America/New_York:20270111T170000']), { horizonDays: 4000 });
  eq(evs.length, 4);
  eq(new Set(evs.map((e) => e.id)).size, 4, 'ids');
  eq(evs[1].title, 'Scrimmage');
});
await test('Regression: an event marked cancelled, and a cancelled time of a repeat, block nothing', () => {
  eq(parseICS(vevent('UID:g', 'SUMMARY:Game', 'STATUS:CANCELLED', 'DTSTART:20270104T160000Z', 'DTEND:20270104T170000Z'), { horizonDays: 4000 }).length, 0);
  eq(utc(ical(master, ['UID:m1', 'RECURRENCE-ID;TZID=America/New_York:20270111T160000', 'STATUS:CANCELLED', 'DTSTART;TZID=America/New_York:20270111T160000', 'DTEND;TZID=America/New_York:20270111T170000'])),
    ['2027-01-04T21:00', '2027-01-18T21:00', '2027-01-25T21:00']);
});
await test('Regression: a reminder inside an event does not rename it', () => {
  const [e] = parseICS(vevent('UID:dent', 'SUMMARY:Dentist', 'DESCRIPTION:Cleaning', 'DTSTART:20270104T160000Z', 'DTEND:20270104T170000Z',
    'BEGIN:VALARM', 'ACTION:EMAIL', 'SUMMARY:Alarm notification', 'DESCRIPTION:This is an event reminder', 'UID:ALARM-1', 'TRIGGER:-PT30M', 'END:VALARM'), { horizonDays: 4000 });
  eq([e.title, e.description, e.uid], ['Dentist', 'Cleaning', 'dent']);
});
const localDays = (text) => parseICS(text, { horizonDays: 4000 }).map((e) => U.dateKey(new Date(e.start)));
await test('Regression: BYSETPOS picks the nth of the month\'s days, not every one of them', () => {
  eq(localDays(vevent('UID:s1', 'SUMMARY:Board', 'DTSTART:20270112T190000', 'DTEND:20270112T200000', 'RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=3')), ['2027-01-12', '2027-02-09', '2027-03-09']);
  eq(localDays(vevent('UID:s2', 'SUMMARY:Report', 'DTSTART:20270129T170000', 'DTEND:20270129T180000', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3')), ['2027-01-29', '2027-02-26', '2027-03-31']);
});
await test('Regression: a daily repeat on weekdays only skips the weekend', () => {
  eq(localDays(vevent('UID:d', 'SUMMARY:Bus', 'DTSTART:20270104T073000', 'DTEND:20270104T080000', 'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=6')),
    ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-11']);
});
await test('Regression: extra dates (RDATE) are added, and EXDATE can still call one off', () => {
  eq(localDays(vevent('UID:r', 'SUMMARY:Tutor', 'DTSTART:20270104T160000', 'DTEND:20270104T170000', 'RRULE:FREQ=WEEKLY;COUNT=2', 'RDATE:20270107T160000,20270109T160000', 'EXDATE:20270109T160000')),
    ['2027-01-04', '2027-01-07', '2027-01-11']);
});
await test('a repeat Cadence cannot read is said so, and blocks only its first time', () => {
  const r = readICS(ical([`UID:h`, 'SUMMARY:Hourly check', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=HOURLY;COUNT=5'],
    [`UID:bh`, 'SUMMARY:Shifts', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=DAILY;BYHOUR=9,17;COUNT=4']));
  eq(r.events.length, 2);
  eq(r.notes.unsupported, ['Hourly check', 'Shifts']);
  ok(icsNotes(r.notes).includes('2 events repeat in a way Cadence cannot read'), icsNotes(r.notes));
});
await test('Regression: time zones by their Mozilla path, Outlook display name, VTIMEZONE location or rules, or fixed offset', () => {
  const at = (tzLines, tzid, day = '20270104') => utc(`BEGIN:VCALENDAR\r\n${tzLines.join('\r\n')}${tzLines.length ? '\r\n' : ''}BEGIN:VEVENT\r\nUID:z\r\nSUMMARY:Z\r\nDTSTART;TZID=${tzid}:${day}T160000\r\nDTEND;TZID=${tzid}:${day}T170000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`)[0];
  eq(at([], '/mozilla.org/20050126_1/America/Chicago'), '2027-01-04T22:00');
  eq(at([], '"(UTC-06:00) Central Time (US & Canada)"'), '2027-01-04T22:00');
  eq(at([], '(UTC-06:00) Central Time (US & Canada)'), '2027-01-04T22:00', 'unquoted, with colons');
  eq(at(['BEGIN:VTIMEZONE', 'TZID:Custom Zone', 'X-LIC-LOCATION:America/Chicago', 'END:VTIMEZONE'], 'Custom Zone'), '2027-01-04T22:00');
  const rules = ['BEGIN:VTIMEZONE', 'TZID:Customized Time Zone',
    'BEGIN:STANDARD', 'DTSTART:16010101T020000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0600', 'RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11', 'END:STANDARD',
    'BEGIN:DAYLIGHT', 'DTSTART:16010101T020000', 'TZOFFSETFROM:-0600', 'TZOFFSETTO:-0500', 'RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3', 'END:DAYLIGHT', 'END:VTIMEZONE'];
  eq(at(rules, 'Customized Time Zone'), '2027-01-04T22:00', 'winter');
  eq(at(rules, 'Customized Time Zone', '20270705'), '2027-07-05T21:00', 'summer');
  eq(at([], 'GMT -0600'), '2027-01-04T22:00');
  eq(at([], 'Central Standard Time (Mexico)'), '2027-01-04T22:00');
});
await test('a time zone Cadence cannot place is read as this computer\'s, and said so', () => {
  const r = readICS(vevent('UID:n', 'SUMMARY:N', 'DTSTART;TZID=Narnia Standard Time:20270104T160000', 'DTEND;TZID=Narnia Standard Time:20270104T170000'));
  eq(r.events[0].start, new Date(2027, 0, 4, 16).toISOString());
  eq(r.notes.zones, ['Narnia Standard Time']);
  ok(icsNotes(r.notes).includes('Narnia Standard Time'), icsNotes(r.notes));
});
await test('Regression: an all-day repeat ends at midnight on the day after a clock change too', () => {
  const evs = parseICS(vevent('UID:ad', 'SUMMARY:Trip', 'DTSTART;VALUE=DATE:20271105', 'DTEND;VALUE=DATE:20271106', 'RRULE:FREQ=DAILY;COUNT=5'), { horizonDays: 4000 });
  ok(evs.every((e) => new Date(e.start).getHours() === 0 && new Date(e.end).getHours() === 0), evs.map((e) => e.end).join(' '));
});
await test('busy or free, as the calendar says it', () => {
  const one = (...l) => parseICS(vevent('UID:b', 'SUMMARY:B', 'DTSTART;VALUE=DATE:20270104', ...l), { horizonDays: 4000 })[0];
  eq([one('TRANSP:OPAQUE').opaque, one('TRANSP:OPAQUE').transparent], [true, false]);
  eq([one().opaque, one().transparent], [undefined, false]);
  eq([one('TRANSP:TRANSPARENT').transparent, one('TRANSP:OPAQUE', 'X-MICROSOFT-CDO-BUSYSTATUS:FREE').transparent], [true, true]);
  eq(one('X-MICROSOFT-CDO-BUSYSTATUS:OOF').opaque, true);
});
await test('one-off events far ahead are kept unless a horizon is asked for', () => {
  const far = vevent('UID:f', 'SUMMARY:Final project', 'DTSTART:20290104T160000Z', 'DTEND:20290104T160000Z');
  eq(readICS(far).events.length, 1, 'a Canvas assignment two years out');
  eq(readICS(far, { horizonDays: 44, singleHorizonDays: 44 }).events.length, 0, 'a link calendar\'s busy time');
});
await test('a link calendar with a repeat Cadence cannot read says so, as the calendar\'s warning', async () => {
  const { runSource } = await import('/src/lib/sources/sources.js');
  const text = ical([`UID:h2`, 'SUMMARY:Hourly check', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`, 'RRULE:FREQ=HOURLY;COUNT=5']);
  const st = { sources: { googleFeed: { enabled: true, url: 'https://calendar.google.com/calendar/ical/x/private-abc/basic.ics' } }, settings: { lookaheadDays: 14 } };
  const got = await runSource('googleFeed', st, { serverFetch: async () => new Response(text) });
  eq(got.events.length, 1);
  ok(/Hourly check.*cannot read/.test(got.warning || ''), got.warning);
  const plain = await runSource('googleFeed', st, { serverFetch: async () => new Response(ical([`UID:p`, 'SUMMARY:P', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`])) });
  eq(plain.warning, undefined);
});
await test('a repeating event is kept as data that expands the same way later', () => {
  const r = readICS(ical(master), { horizonDays: 4000 });
  eq(r.series.length, 1);
  const again = expandSeries(JSON.parse(JSON.stringify(r.series[0])), Date.UTC(2027, 0, 1), Date.UTC(2027, 1, 1));
  eq(again.map((e) => e.start.slice(0, 16)), ['2027-01-04T21:00', '2027-01-11T21:00', '2027-01-18T21:00', '2027-01-25T21:00']);
  eq(again.map((e) => e.id), r.events.map((e) => e.id), 'the same ids, so nothing is added twice');
});

// Regression: requests from the browser to an AI company had no time limit,
// so a stalled connection left a guide, a dictation or a question waiting for ever.
log('\nRequests with a time limit (src/lib/util.js fetchJsonWithin)');
await test('Regression: a request that never answers gives up, and says it ran out of time', async () => {
  const real = window.fetch;
  window.fetch = (url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))));
  try {
    const err = await U.fetchJsonWithin('https://api.example.test/x', {}, 50).catch((e) => e);
    eq([err.timedOut, err.message], [true, 'That took too long. Try again.']);
  } finally { window.fetch = real; }
});
await test('an answer that starts and then stalls is given up on too', async () => {
  const real = window.fetch;
  window.fetch = async (url, init) => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"a":')); init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); } }));
  try { eq((await U.fetchJsonWithin('https://api.example.test/x', {}, 50).catch((e) => e)).timedOut, true); } finally { window.fetch = real; }
});
await test('an answer that is not JSON comes back as null data, with its status', async () => {
  const real = window.fetch;
  window.fetch = async () => new Response('<html>busy</html>', { status: 503 });
  try { const { res, data } = await U.fetchJsonWithin('https://api.example.test/x', {}, 1000); eq([res.status, data], [503, null]); } finally { window.fetch = real; }
});
await test('Regression: the assistant through Cadence\'s server, unreachable, falls back to the on-device reader', async () => {
  const { proxyTransport, AssistantUnavailable } = await import('/src/lib/agentllm.js');
  const real = window.fetch;
  window.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const err = await proxyTransport('https://site.example.test/api/agent', async () => 'tok')([{ role: 'user', content: 'hi' }]).catch((e) => e);
    ok(err instanceof AssistantUnavailable, String(err));
  } finally { window.fetch = real; }
});
await test('Regression: dictation keeps a due date the model gives without a time as the end of that day, here', async () => {
  const { parseDictation } = await import('/src/lib/ai.js');
  const real = window.fetch;
  window.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ title: 'Lab report', courseName: 'Chemistry', description: '', dueISO: '2026-12-11', points: 10, estimateMin: 60, category: 'lab' }) }], stop_reason: 'end_turn' }));
  try {
    const got = await parseDictation({ useAI: true, apiKey: 'fake-key-for-tests' }, 'Lab report due Friday', { now: new Date(2026, 11, 7, 10) });
    eq(got.dueISO, '2026-12-11T23:59');
    eq(new Date(got.dueISO).getDate(), 11, 'read as another day here');
  } finally { window.fetch = real; }
});
await test('Regression: a dictated due date is read as local time, and one that is not a date is dropped, not the whole draft', async () => {
  const { localDue } = await import('/src/lib/ai.js');
  eq(['2026-12-11', '2026-12-11T15:30', '2026-12-11T23:59:00Z', '2026-12-11T09:00:00-05:00', 'Friday 11:59pm', '2026-02-30', '2026-12-11T25:00', ''].map(localDue),
    ['2026-12-11T23:59', '2026-12-11T15:30', '2026-12-11T23:59', '2026-12-11T09:00', '', '', '', '']);
});

// ============================================================ canvasFeed.js
log('\nCanvas feeds (src/lib/sources/canvasFeed.js)');
await test('an assignment in the feed becomes work to schedule, with the API client\'s id', () => {
  const f = CF.parseCanvasFeed(ical(
    ['UID:event-assignment-118985@nueva.instructure.com', 'SUMMARY:Essay 2 [ENG-11]', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(mon)}`, 'URL:https://nueva.instructure.com/courses/42/assignments/118985'],
    ['UID:event-calendar-event-7@nueva.instructure.com', 'SUMMARY:Lab [BIO]', `DTSTART:${icsLocal(mon)}`, `DTEND:${icsLocal(monEnd)}`]
  ));
  eq(f.assignments.map((a) => [a.id, a.title, a.courseName, a.courseId, a.status]), [['canvas_assignment_118985', 'Essay 2', 'ENG-11', '42', 'todo']]);
  eq(f.events.map((e) => e.title), ['Lab · BIO']);
  eq(f.count, 2);
});
await test('the secret feed address is never shown whole', () => {
  const masked = CF.maskFeedUrl('https://nueva.instructure.com/feeds/calendars/user_AbC123secretTOKEN987654.ics');
  eq(masked, 'https://nueva.instructure.com/…987654.ics');
  ok(!CF.maskFeedUrl('https://nueva.instructure.com/feeds/calendars/user_secretTOKEN.ics?x=1').includes('secretTOKEN'), 'a link with a query leaks');
});
await test('Regression: a feed link pasted as http:// is still fetched over https', async () => {
  const asked = [];
  const fetchImpl = async (u) => { asked.push(u); return new Response('BEGIN:VCALENDAR\nEND:VCALENDAR'); };
  for (const link of ['http://s.instructure.com/feeds/calendars/user_SECRET.ics', ' webcal://s.instructure.com/feeds/calendars/user_SECRET.ics', 'HTTP://s.instructure.com/feeds/calendars/user_SECRET.ics']) {
    await CF.fetchCanvasFeed(link, { fetchImpl });
  }
  eq(asked, Array(3).fill('https://s.instructure.com/feeds/calendars/user_SECRET.ics'));
});
await test('recognises a Canvas link and a Canvas calendar file', () => {
  ok(CF.looksLikeFeedUrl('https://nueva.instructure.com/feeds/calendars/user_abc.ics'));
  ok(!CF.looksLikeFeedUrl('https://calendar.google.com/calendar/ical/x/basic.ics'));
  ok(CF.looksLikeCanvasIcs('PRODID:-//Instructure//Canvas'));
  ok(!CF.looksLikeCanvasIcs('PRODID:-//Google Inc//Google Calendar'));
});
await test('fetching reports Cadence\'s own reason, and refuses a page that is not a calendar', async () => {
  const reply = (body, status = 200) => async () => new Response(body, { status });
  let err = await CF.fetchCanvasFeed('webcal://x/feeds/calendars/a.ics', { fetchImpl: reply('{"error":"Copy it again from Canvas."}', 404) }).catch((e) => e.message);
  eq(err, 'Copy it again from Canvas.');
  err = await CF.fetchCanvasFeed('https://x/feeds/calendars/a.ics', { fetchImpl: reply('<html>login</html>') }).catch((e) => e.message);
  eq(err, "That URL didn't return a calendar");
  err = await CF.fetchCanvasFeed('', {}).catch((e) => e.message);
  eq(err, 'No Canvas feed URL saved yet');
});

// ============================================================ canvas.js
log('\nReading Canvas from inside Canvas (src/lib/canvas.js)');
const CV = await import('/src/lib/canvas.js');
const soon = new Date(Date.now() + 3 * 86400e3).toISOString();
await test('Regression: a graded quiz or discussion has one key, whether the planner or the course list found it', () => {
  const fromPlanner = [
    { plannable_type: 'quiz', plannable_id: 77, course_id: 9, plannable: { id: 77, assignment_id: 501, title: 'Unit 3 quiz', due_at: soon } },
    { plannable_type: 'discussion_topic', plannable_id: 31, course_id: 9, plannable: { id: 31, assignment_id: 502, title: 'Forum post', todo_date: soon } }
  ].map((i) => CV.taskFromPlannerItem(i));
  const fromCourse = [
    { id: 501, name: 'Unit 3 quiz', due_at: soon, is_quiz_assignment: true, quiz_id: 77, submission_types: ['online_quiz'], points_possible: 10 },
    { id: 502, name: 'Forum post', due_at: soon, discussion_topic: { id: 31 }, submission_types: ['discussion_topic'], points_possible: 5 }
  ].map((a) => CV.taskFromAssignment(a, { id: 9, name: 'Bio' }));
  eq(fromPlanner.map((t) => t.id), ['canvas_assignment_501', 'canvas_assignment_502']);
  eq(fromCourse.map((t) => t.id), ['canvas_assignment_501', 'canvas_assignment_502']);
  // The key the planner used to save it under, so a saved copy can be moved.
  eq(fromPlanner.map((t) => t.legacyId), ['canvas_quiz_77', 'canvas_discussion_topic_31']);
  // Its guide is read by the quiz's or the topic's own id, either way.
  eq(fromPlanner.map((t) => [t.canvasType, t.canvasId]), [['quiz', '77'], ['discussion_topic', '31']]);
  eq(fromCourse.map((t) => [t.canvasType, t.canvasId]), [['quiz', '77'], ['discussion_topic', '31']]);
});
await test('an ungraded quiz keeps its own key, and a plain assignment is read by its own id', () => {
  const t = CV.taskFromPlannerItem({ plannable_type: 'quiz', plannable_id: 78, plannable: { id: 78, title: 'Practice quiz', due_at: soon } });
  eq([t.id, 'legacyId' in t, t.canvasType, t.canvasId], ['canvas_quiz_78', false, 'quiz', '78']);
  const a = CV.taskFromAssignment({ id: 600, name: 'Lab report', due_at: soon, submission_types: ['online_upload'], points_possible: 20 }, { id: 9, name: 'Bio' });
  eq([a.id, a.canvasType, a.canvasId], ['canvas_assignment_600', 'assignment', '600']);
});
await test('Regression: only a Canvas site is taken as the Canvas address, and a Canvas link must lead to it', () => {
  eq(['https://nueva.instructure.com/courses/1', 'https://x.canvaslms.com', 'http://nueva.instructure.com', 'https://evil.example',
    'https://instructure.com.evil.example', 'https://instructure.com', 'javascript:alert(1)', '', null].map(CV.canvasOrigin),
  ['https://nueva.instructure.com', 'https://x.canvaslms.com', '', '', '', '', '', '', '']);
  const host = 'https://nueva.instructure.com';
  eq(['/courses/1/assignments/2', 'https://nueva.instructure.com/courses/1', 'https://evil.example/login', '//evil.example/x', 'javascript:alert(1)', null]
    .map((u) => CV.onCanvas(u, host)), ['/courses/1/assignments/2', 'https://nueva.instructure.com/courses/1', null, null, null, null]);
  eq(CV.onCanvas('/courses/1', ''), null, 'with no Canvas address known');
});
await test('Regression: work deleted or dismissed in Canvas is found only where the lists read were whole', () => {
  const now = Date.now(), day = 86400e3;
  const at = (d) => new Date(now + d * day).toISOString();
  const list = (xs, complete = true) => Object.assign(xs, { complete });
  const task = (id, extra = {}) => ({ id, source: 'canvas', courseId: '9', due: at(3), status: 'todo', ...extra });
  const tasks = Object.fromEntries([
    task('canvas_assignment_1'),                                   // in the planner
    task('canvas_assignment_2', { courseId: '7' }),                // in nothing, inside the planner's window
    task('canvas_assignment_3', { due: at(90) }),                  // in nothing; its course's whole list came back
    task('canvas_assignment_4', { due: at(90), courseId: '8' }),   // its course list was cut short
    task('canvas_assignment_5', { due: at(90) }),                  // in its course's list
    task('canvas_assignment_11', { due: at(29.5), courseId: '7' }),// too near the window's end to tell
    task('canvas_quiz_7'),                                         // dismissed in the planner
    task('canvas_assignment_6'),                                   // dismissed, though the course list has it
    task('canvas_assignment_12', { source: 'canvas-feed' }),       // the feed's: not judged here
    task('m1', { source: 'manual' })
  ].map((t) => [t.id, t]));
  const items = [
    { plannable_type: 'assignment', plannable_id: 1, plannable: { id: 1 } },
    { plannable_type: 'quiz', plannable_id: 7, plannable: { id: 7 }, planner_override: { dismissed: true } },
    { plannable_type: 'quiz', plannable_id: 60, plannable: { id: 60, assignment_id: 6 }, planner_override: { dismissed: true } }
  ];
  const courses = [{ id: 9, assignments: list([{ id: 5 }, { id: 6 }]) }, { id: 8, assignments: list([], false) }, { id: 7, assignments: null }];
  const span = { from: now - 30 * day, to: now + 30 * day };
  let r = CV.goneFromCanvas(tasks, { planner: { items: list([...items]), ...span }, courses });
  eq(r.gone, ['canvas_assignment_2', 'canvas_assignment_3', 'canvas_quiz_7', 'canvas_assignment_6']);
  eq([...r.dismissed], ['canvas_quiz_7', 'canvas_assignment_6', 'canvas_quiz_60']);
  // A planner cut short (or a sign-in page instead of it) shows nothing gone;
  // a dismissal and a whole course list still count.
  r = CV.goneFromCanvas(tasks, { planner: { items: list([...items], false), ...span }, courses });
  eq(r.gone, ['canvas_assignment_3', 'canvas_quiz_7', 'canvas_assignment_6']);
  eq(CV.goneFromCanvas(tasks, {}).gone, []);
});

// ============================================================ replanner.js
log('\nCanvas calendar feed tasks (src/lib/replanner.js)');
const R = await import('/src/lib/replanner.js');
await test('Regression: an assignment gone from the Canvas calendar feed leaves the plan, unless the student did something with it', () => {
  const now = Date.now(), day = 86400e3;
  const due = new Date(now + 3 * day).toISOString();
  const feedTask = (id, extra = {}) => ({ id, source: 'canvas-feed', title: id, due, status: 'todo', ...extra });
  const LINK = 'https://s.instructure.com/feeds/calendars/user_abc.ics';
  const make = (feed) => ({
    tasks: {
      canvas_assignment_1: feedTask('canvas_assignment_1'),                         // still in the feed
      canvas_assignment_2: feedTask('canvas_assignment_2'),                         // gone
      canvas_assignment_3: feedTask('canvas_assignment_3', { userEstimateMin: 40 }),// gone, the student's estimate
      canvas_assignment_4: feedTask('canvas_assignment_4'),                         // gone, time logged
      canvas_assignment_5: feedTask('canvas_assignment_5'),                         // gone, a block started
      canvas_assignment_6: feedTask('canvas_assignment_6', { estimateBoost: 30 }),  // gone, more time asked for
      canvas_assignment_7: feedTask('canvas_assignment_7', { status: 'done' }),     // gone, finished
      canvas_assignment_8: feedTask('canvas_assignment_8', { due: new Date(now - 3 * day).toISOString() }), // due before the read
      canvas_assignment_9: feedTask('canvas_assignment_9', { source: 'canvas' }),  // read inside Canvas
      m1: { id: 'm1', source: 'manual', title: 'Poster', due, status: 'todo' }
    },
    logs: [{ taskId: 'canvas_assignment_4', actualMin: 10 }],
    plan: { sessions: [{ taskId: 'canvas_assignment_5', startedAt: new Date(now - 3600e3).toISOString() }] },
    sources: { canvasFeed: { enabled: true, url: LINK, readFrom: LINK, lastSync: new Date(now - 60e3).toISOString(), assignments: [feedTask('canvas_assignment_1')], ...feed } }
  });
  let st = make({});
  R.mergeSourceAssignments(st);
  eq(Object.keys(st.tasks).sort(),
    ['canvas_assignment_1', 'canvas_assignment_3', 'canvas_assignment_4', 'canvas_assignment_5', 'canvas_assignment_6', 'canvas_assignment_7', 'canvas_assignment_8', 'canvas_assignment_9', 'm1']);
  // A feed that is off or never read, a list from a file, or the list of a
  // link since removed or changed, removes nothing.
  for (const feed of [{ enabled: false }, { lastSync: null }, { readFrom: null }, { url: '' }, { url: `${LINK}?new` }]) {
    st = make(feed);
    R.mergeSourceAssignments(st);
    eq(Object.keys(st.tasks).length, 10, JSON.stringify(feed));
  }
  eq([R.untouched(st, st.tasks.canvas_assignment_2), R.untouched(st, st.tasks.canvas_assignment_6), R.untouched(st, undefined)], [true, false, false]);
});
await test('the feed\'s list records the link it was read from; a file\'s list records none', async () => {
  const SRC = await import('/src/lib/sources/sources.js');
  const LINK = 'https://s.instructure.com/feeds/calendars/user_abc.ics';
  const state = { settings: { lookaheadDays: 14 }, sources: { canvasFeed: { enabled: true, url: LINK } } };
  const feed = async () => new Response('BEGIN:VCALENDAR\nEND:VCALENDAR');
  const results = await SRC.runAll(state, { feedFetch: feed }, { only: 'canvasFeed' });
  SRC.applyResults(state, results);
  eq([results.canvasFeed.ok, state.sources.canvasFeed.readFrom], [true, LINK]);
  SRC.applyResults(state, { canvasFeed: { ok: false, at: new Date().toISOString(), error: 'offline' } });
  eq(state.sources.canvasFeed.readFrom, LINK, 'a failed read keeps the last list and its link');
  SRC.applyImported(state, 'canvasFeed', { assignments: [], events: [] });
  eq(state.sources.canvasFeed.readFrom, null);
});

// ============================================================ estimator.js
log('\nTime estimates (src/lib/estimator.js)');
await test('every estimate is a whole number of minutes between 10 and 8 hours', () => {
  for (const t of [{ title: 'Essay' }, { title: 'Read chapter 4', points: 10 }, { title: 'x', description: 'word '.repeat(5000) }, { title: '' }, {}]) {
    const r = E.estimate(t);
    ok(Number.isFinite(r.minutes) && r.minutes >= 10 && r.minutes <= 480 && r.minutes % 5 === 0, `${JSON.stringify(t).slice(0, 40)} gave ${r.minutes}`);
    ok(r.low <= r.minutes && r.minutes <= r.high, 'range');
  }
});
await test('Regression: points that are not a number do not make the estimate NaN', () => {
  for (const points of ['lots', NaN, -20, Infinity, {}]) {
    const r = E.estimate({ title: 'Worksheet', points });
    ok(Number.isFinite(r.minutes) && Number.isFinite(r.low) && Number.isFinite(r.high), `points ${String(points)} gave ${r.minutes}`);
  }
});
await test('learning moves the estimate toward how long it really took, within limits', () => {
  let m = { biases: {}, globalFactor: 1 };
  const before = E.estimate({ title: 'Problem set', courseId: 'c1', category: 'problemset' }, m).minutes;
  for (let i = 0; i < 5; i++) m = E.learn(m, { courseId: 'c1', category: 'problemset', estimateMin: 30, actualMin: 60 });
  const after = E.estimate({ title: 'Problem set', courseId: 'c1', category: 'problemset' }, m).minutes;
  ok(after > before, `${before} -> ${after}`);
  ok(E.learnedFactor(m, 'c1', 'problemset').factor <= 3, 'factor capped');
  eq(E.learn(m, { courseId: 'c1', category: 'problemset', estimateMin: 0, actualMin: 60 }), m, 'no estimate, no change');
  const wild = E.learn(m, { courseId: 'c1', category: 'problemset', estimateMin: 1, actualMin: 1e9 });
  ok(Number.isFinite(wild.globalFactor) && wild.globalFactor <= 2, 'one wild night is capped');
});

// ============================================================ outline.js
log('\nOutline limits (src/lib/outline.js)');
await test('an outline is cut to size, and answers are taken out', () => {
  const long = 'a'.repeat(500);
  const o = sanitizeOutline({ asks: long, steps: Array(20).fill('Read the prompt'), structure: ['x = 4', 'Intro'], review: [], questions: [] });
  ok(o.asks.length <= OUTLINE_LIMITS.asks, 'asks cut');
  ok(o.steps.length <= OUTLINE_LIMITS.steps.count, 'steps cut');
  eq(o.structure, ['Intro']);
  const total = [o.asks, ...o.steps, ...o.structure, ...o.review, ...o.questions].join('').length;
  ok(total <= OUTLINE_LIMITS.total, `total ${total}`);
  eq(sanitizeOutline(null), null);
  eq(sanitizeOutline('the answer is 4'), null);
  // Regression: a step sent as an object or a number reached the student as "[object Object]".
  eq(sanitizeOutline({ steps: [{ title: 'Read' }, 5, null] }), null);
  eq(sanitizeOutline({ asks: 'Plan it.', steps: [{ title: 'Read' }, 'Read the prompt'] }).steps, ['Read the prompt']);
});
await test('an assignment with a smuggled field or the wrong types is refused', () => {
  ok(checkAssignment(JSON.parse('{"title":"Essay","__proto__":{"admin":true}}')), '__proto__');
  ok(checkAssignment({ title: 'Essay', instructions: 'x'.repeat(4001) }), 'too long');
  ok(checkAssignment({ title: ['Essay'] }), 'not text');
  ok(checkAssignment([]), 'a list');
  eq(checkAssignment({ title: 'Essay', course: 'English', due: 'Friday' }), null);
});

// ============================================================ googleCalendar.js
log('\nWriting the plan to Google Calendar (src/lib/sources/googleCalendar.js)');
// A stand-in Google Calendar holding the student's own events and Cadence's.
// `honorFilter: false` plays a Google that ignores the tag filter, to check
// that Cadence's own check is what protects the student's events. `events`
// is the main calendar ('primary'); g.cal(id) is any other. `honorWindow`
// lists only what Google would for the times asked (an event's end after
// timeMin, its start before timeMax), `delay` makes each answer take that
// many milliseconds, and `g.hook`, when it returns something, answers instead.
function fakeGoogle({ honorFilter = true, honorWindow = false, delay = 0 } = {}) {
  const events = new Map();
  const cals = new Map([['primary', events]]);
  let n = 0;
  const g = {
    events, requests: [], hook: null,
    cal(id) { if (!cals.has(id)) cals.set(id, new Map()); return cals.get(id); },
    add(ev, cal = 'primary') { const id = ev.id || `ev${++n}`; g.cal(cal).set(id, { ...ev, id, status: 'confirmed' }); return id; }
  };
  const realFetch = window.fetch;
  g.install = () => {
    window.fetch = async (input, init = {}) => {
      const url = new URL(String(input instanceof URL ? input.href : input));
      if (url.host !== 'www.googleapis.com') return realFetch(input, init);
      const method = init.method || 'GET';
      g.requests.push(`${method} ${url.pathname.split('/events')[1] || ''}`);
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const id = decodeURIComponent(url.pathname.split('/events/')[1] || '');
      const calId = decodeURIComponent(url.pathname.split('/calendars/')[1]?.split('/')[0] || '');
      if (g.hook) { const r = await g.hook({ method, calId, id, init }); if (r) return r; }
      const events = g.cal(calId);
      if (method === 'GET') {
        const filter = url.searchParams.get('privateExtendedProperty');
        let items = [...events.values()];
        if (filter && honorFilter) { const [k, v] = filter.split('='); items = items.filter((e) => e.extendedProperties?.private?.[k] === v); }
        if (honorWindow) {
          const from = +new Date(url.searchParams.get('timeMin')), to = +new Date(url.searchParams.get('timeMax'));
          items = items.filter((e) => +new Date(e.end.dateTime) > from && +new Date(e.start.dateTime) < to);
        }
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      if (method === 'POST') { const body = JSON.parse(init.body); const nid = g.add(body, calId); return new Response(JSON.stringify(events.get(nid))); }
      if (!events.has(id)) return new Response('{"error":{"message":"Not Found"}}', { status: 404 });
      if (method === 'PATCH') { events.set(id, { ...events.get(id), ...JSON.parse(init.body) }); return new Response(JSON.stringify(events.get(id))); }
      if (method === 'DELETE') { events.delete(id); return new Response(null, { status: 204 }); }
      return new Response('', { status: 400 });
    };
    return () => { window.fetch = realFetch; };
  };
  return g;
}
const block = (key, h, title = `Study ${key}`) => ({ key, itemId: key, title, start: at(h, 0, 10).toISOString(), end: at(h + 1, 0, 10).toISOString() });
const own = (key, h, title = `Study ${key}`) => ({ ...G.toGoogleEvent(block(key, h, title)) });
const personal = { summary: 'Grandma\'s birthday', start: { dateTime: at(18, 0, 10).toISOString() }, end: { dateTime: at(20, 0, 10).toISOString() } };

await test('every event Cadence writes carries its tag and a key', () => {
  const ev = G.toGoogleEvent(block('k1', 16));
  // and the fingerprint of the words Cadence wrote in it ("Scheduled by Cadence")
  eq(ev.extendedProperties.private, { cadenceBlock: 'v1', cadenceKey: 'k1', cadenceItem: 'k1', cadenceDesc: 'cr8ada' });
});
await test('adds new blocks, moves changed ones and removes dropped ones', async () => {
  const g = fakeGoogle();
  const a = g.add(own('a', 15)); const b = g.add(own('b', 16)); g.add(own('c', 17));
  const undo = g.install();
  try {
    const r = await G.reconcileBlocks('tok', 'primary', [block('a', 15), block('b', 19), block('d', 21)]);
    eq([r.created, r.updated, r.deleted], [1, 1, 1]);
    eq(r.map.a, a); eq(r.map.b, b);
    eq([...g.events.values()].map((e) => e.extendedProperties.private.cadenceKey).sort(), ['a', 'b', 'd']);
  } finally { undo(); }
});
await test('changes nothing when the calendar already matches', async () => {
  const g = fakeGoogle();
  g.add(own('a', 15));
  const undo = g.install();
  try {
    const r = await G.reconcileBlocks('tok', 'primary', [block('a', 15)]);
    eq([r.created, r.updated, r.deleted], [0, 0, 0]);
    eq(g.requests.filter((x) => !x.startsWith('GET')), []);
  } finally { undo(); }
});
await test('never touches the student\'s own events', async () => {
  const g = fakeGoogle();
  const mine = g.add(personal);
  g.add(own('a', 15));
  const undo = g.install();
  try {
    await G.reconcileBlocks('tok', 'primary', []);
    eq(await G.removeAllBlocks('tok', 'primary'), 0);
    eq([...g.events.keys()], [mine]);
  } finally { undo(); }
});
await test('Regression: never deletes an untagged event, even if Google ignores the tag filter', async () => {
  const g = fakeGoogle({ honorFilter: false });
  const mine = g.add(personal);
  const tagged = g.add(own('a', 15));
  const undo = g.install();
  try {
    await G.reconcileBlocks('tok', 'primary', []);
    ok(g.events.has(mine), 'the student\'s event was deleted');
    ok(!g.events.has(tagged), 'Cadence\'s own event was left behind');
    g.add(own('z', 15));
    eq(await G.removeAllBlocks('tok', 'primary'), 1);
    ok(g.events.has(mine), 'removeAllBlocks deleted the student\'s event');
  } finally { undo(); }
});
await test('Regression: a duplicate of a kept block (from an interrupted sync) is cleaned up', async () => {
  const g = fakeGoogle();
  const first = g.add(own('a', 15)); g.add(own('a', 15)); g.add(own('a', 15));
  const undo = g.install();
  try {
    const r = await G.reconcileBlocks('tok', 'primary', [block('a', 15)]);
    eq([...g.events.keys()], [first]);
    eq(r.deleted, 2);
  } finally { undo(); }
});
await test('an expired Google session stops the sync so the student can sign in again', async () => {
  const realFetch = window.fetch;
  window.fetch = async (input, init) => (String(input).includes('googleapis') ? new Response('{}', { status: 401 }) : realFetch(input, init));
  try {
    const e = await G.reconcileBlocks('tok', 'primary', [block('a', 15)]).catch((x) => x);
    eq(e?.code, 401);
  } finally { window.fetch = realFetch; }
});
await test('Regression: a delete that fails during a sync is reported, not taken as done', async () => {
  const run = async (answer) => {
    const g = fakeGoogle();
    g.add(own('gone1', 15)); g.add(own('gone2', 16));
    g.hook = ({ method }) => (method === 'DELETE' ? answer() : null);
    const undo = g.install();
    try {
      const r = await G.reconcileBlocks('tok', 'primary', []).catch((e) => ({ thrown: e }));
      return { r, left: g.events.size, deletes: g.requests.filter((x) => x.startsWith('DELETE')).length };
    } finally { undo(); }
  };
  // An expired sign-in stops the sync at once, so the student is asked to sign in again.
  const expired = await run(() => new Response('{}', { status: 401 }));
  eq([expired.r.thrown?.code, expired.deletes], [401, 1]);
  const offline = await run(() => Promise.reject(new TypeError('Failed to fetch')));
  eq([offline.r.errors?.length, offline.r.deleted, offline.left], [2, 0, 2]);
  ok(/^Study gone1: Failed to fetch$/.test(offline.r.errors[0]), offline.r.errors[0]);
  // One Google says is gone already is not a failure.
  const gone = await run(() => new Response('{"error":{"message":"Resource has been deleted"}}', { status: 410 }));
  eq(gone.r.errors, []);
  const notFound = await run(() => new Response('{"error":{"message":"Not Found"}}', { status: 404 }));
  eq(notFound.r.errors, []);
});
await test('Regression: a changed course name or link reaches the event on Google', async () => {
  const g = fakeGoogle();
  const id = g.add(G.toGoogleEvent({ ...block('k', 15), description: 'Biology. Scheduled by Cadence.' }));
  const undo = g.install();
  try {
    const now = { ...block('k', 15), description: 'Chemistry. Scheduled by Cadence.\nhttps://school.instructure.com/courses/1/assignments/2' };
    const r = await G.reconcileBlocks('tok', 'primary', [now]);
    eq([r.updated, g.events.get(id).description], [1, now.description]);
    eq((await G.reconcileBlocks('tok', 'primary', [now])).updated, 0, 'updated again with nothing changed');
    // An event written before Cadence kept a fingerprint of its words is judged by the words.
    delete g.events.get(id).extendedProperties.private.cadenceDesc;
    g.events.get(id).description = 'Biology. Scheduled by Cadence.';
    eq((await G.reconcileBlocks('tok', 'primary', [now])).updated, 1);
    eq(g.events.get(id).description, now.description);
  } finally { undo(); }
});
await test('Regression: a block the plan moved is moved on Google, keeping its event and what the student added to it', async () => {
  const g = fakeGoogle();
  const essay = (h, m = 0) => ({ key: `essay|${at(h, m, 10).toISOString()}`, itemId: 'essay', title: 'Essay', start: at(h, m, 10).toISOString(), end: at(h, m + 45, 10).toISOString(), description: 'English. Scheduled by Cadence.' });
  const undo = g.install();
  try {
    await G.reconcileBlocks('tok', 'primary', [essay(19)]);
    const [id] = [...g.events.keys()];
    // The student adds a note and a reminder of their own on Google.
    Object.assign(g.events.get(id), { description: 'English. Scheduled by Cadence.\nBring the rubric', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] } });
    const r = await G.reconcileBlocks('tok', 'primary', [essay(19, 15)]);
    eq([r.created, r.updated, r.deleted, r.map[essay(19, 15).key]], [0, 1, 0, id]);
    const ev = g.events.get(id);
    eq([g.events.size, ev.start.dateTime, ev.extendedProperties.private.cadenceKey], [1, at(19, 15, 10).toISOString(), essay(19, 15).key]);
    eq([ev.description, ev.reminders.overrides[0].minutes], ['English. Scheduled by Cadence.\nBring the rubric', 30]);
  } finally { undo(); }
});
await test('Regression: when the plan shifts two blocks of one assignment, each keeps its own event', async () => {
  const g = fakeGoogle();
  const part = (day, h, m, p) => ({ key: `essay|${at(h, m, day).toISOString()}`, itemId: 'essay', title: `Essay · part ${p}/3`, start: at(h, m, day).toISOString(), end: at(h, m + 45, day).toISOString() });
  const undo = g.install();
  try {
    await G.reconcileBlocks('tok', 'primary', [part(10, 16, 0, 1), part(10, 17, 0, 2), part(11, 16, 0, 3)]);
    const was = Object.fromEntries([...g.events.values()].map((e) => [e.summary, e.id]));
    // Both of Tuesday's blocks start 20 minutes later; Wednesday's goes to Thursday.
    const r = await G.reconcileBlocks('tok', 'primary', [part(10, 16, 20, 1), part(10, 17, 20, 2), part(12, 16, 0, 3)]);
    eq([r.created, r.updated, r.deleted], [1, 2, 1]);
    const now = Object.fromEntries([...g.events.values()].map((e) => [e.summary, e]));
    eq([now['Essay · part 1/3'].id, now['Essay · part 2/3'].id], [was['Essay · part 1/3'], was['Essay · part 2/3']]);
    eq([now['Essay · part 1/3'].start.dateTime, now['Essay · part 2/3'].start.dateTime], [at(16, 20, 10).toISOString(), at(17, 20, 10).toISOString()]);
    // Another item's left-over event is never moved onto this one's block.
    g.add(own('quiz', 15));
    const r2 = await G.reconcileBlocks('tok', 'primary', [part(10, 16, 20, 1), part(10, 17, 20, 2), part(12, 16, 0, 3), { ...block('essay2', 15), itemId: 'essay' }]);
    eq([r2.created, r2.updated, r2.deleted], [1, 0, 1]);
  } finally { undo(); }
});
await test('Regression: when the plan moves an evening\'s blocks of one assignment by most of an hour, each part keeps its own event and the note on it', async () => {
  const part = (h, m, p) => ({ key: `essay|${at(h, m, 10).toISOString()}`, itemId: 'essay', title: `Essay · part ${p}/2`, start: at(h, m, 10).toISOString(), end: at(h, m + 45, 10).toISOString() });
  // How far the evening moves, and whether Google lists the later event first.
  for (const [shift, laterFirst] of [[45, false], [-45, false], [30, true]]) {
    const g = fakeGoogle();
    const undo = g.install();
    try {
      // Written by an earlier push: part 1 at 4pm, with the student's note, and part 2 at 5pm.
      const [one, two] = laterFirst ? [G.toGoogleEvent(part(17, 0, 2)), G.toGoogleEvent(part(16, 0, 1))].map((ev) => g.add(ev)).reverse()
        : [G.toGoogleEvent(part(16, 0, 1)), G.toGoogleEvent(part(17, 0, 2))].map((ev) => g.add(ev));
      g.events.get(one).description = 'Scheduled by Cadence\nBring the rubric';
      const r = await G.reconcileBlocks('tok', 'primary', [part(16, shift, 1), part(17, shift, 2)]);
      eq([r.created, r.updated, r.deleted], [0, 2, 0], `moved ${shift} minutes:`);
      eq([g.events.get(one).summary, g.events.get(one).start.dateTime, g.events.get(one).description],
        ['Essay · part 1/2', at(16, shift, 10).toISOString(), 'Scheduled by Cadence\nBring the rubric'], `moved ${shift} minutes, part 1:`);
      eq([g.events.get(two).summary, g.events.get(two).start.dateTime], ['Essay · part 2/2', at(17, shift, 10).toISOString()], `moved ${shift} minutes, part 2:`);
    } finally { undo(); }
  }
});

// Pushing the plan (src/lib/sources/sources.js) reads it as stored, so these
// keep one in this page's storage, and hold a Google sign-in in memory as the
// extension does.
const S = await import('/src/lib/sources/sources.js');
const ST = await import('/src/lib/store.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3600e3;
// `h` hours (and `m` minutes) from now, on the quarter hour, as plans are.
const fromNow = (h, m = 0) => new Date(Math.ceil(Date.now() / 9e5) * 9e5 + h * HOUR + m * 60e3);
const signIn = () => G.hold({ accessToken: 'tok', expiresAt: Date.now() + HOUR, scopes: [G.SCOPES.read, G.SCOPES.write] });
const planned = (taskId, start, minutes = 45, more = {}) => ({ id: `s_${taskId}_${+new Date(start)}`, taskId, title: taskId, minutes,
  start: new Date(start).toISOString(), end: new Date(+new Date(start) + minutes * 60e3).toISOString(), ...more });
// The event an earlier push wrote for a planned block.
const pushedEvent = (s) => G.toGoogleEvent({ key: `${s.taskId}|${s.start}`, itemId: s.taskId, title: s.title, start: s.start, end: s.end, description: 'Scheduled by Cadence.' });
const itemsOn = (events) => [...events.values()].map((e) => e.extendedProperties?.private?.cadenceItem).sort();
async function storePlan(sessions, { tasks = null, calendar = 'primary' } = {}) {
  const st = await ST.loadState();
  st.tasks = tasks || {
    essay: { id: 'essay', title: 'Essay', status: 'todo', pushToGoogle: true },
    lab: { id: 'lab', title: 'Lab', status: 'todo', pushToGoogle: true }
  };
  st.plan = { sessions };
  st.sources.google = { ...st.sources.google, enabled: true, push: true, pushCalendarId: calendar,
    calendars: [{ id: 'me@example.com', name: 'Me', primary: true, selected: true, canWrite: true }] };
  return ST.saveState(st);
}

await test('Regression: two pushes at once add each block once, not twice', async () => {
  const g = fakeGoogle({ delay: 5 });
  const st = await storePlan([planned('essay', fromNow(2)), planned('essay', fromNow(4))]);
  signIn();
  const undo = g.install();
  try {
    const [a, b] = await Promise.all([S.pushGoogle(st), S.pushGoogle(st)]);
    eq(g.events.size, 2, 'events on the calendar');
    eq([a.created, b.created], [2, 0]);
  } finally { undo(); }
});
await test('Regression: a push waits while another page or the background worker is pushing, then pushes the plan as stored by then', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2)), planned('lab', fromNow(3))]);
  signIn();
  const undo = g.install();
  let release = () => {};
  await new Promise((taken) => navigator.locks.request('cadence-google-push', () => { taken(); return new Promise((r) => { release = r; }); }));
  try {
    const push = S.pushGoogle(st);
    await sleep(60);
    eq(g.requests, [], 'Google was written to while another push held the lock');
    // Meanwhile another page stops adding the lab's blocks.
    await ST.update((s) => { s.tasks.lab.pushToGoogle = false; return s; });
    release();
    const r = await push;
    eq([r.created, itemsOn(g.events)], [1, ['essay']]);
  } finally { release(); undo(); }
});
await test('Regression: a Google request that never answers is given up, and the next push can run', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2)), planned('essay', fromNow(4))]);
  signIn();
  const before = G.CALENDAR_LIMITS.requestMs;
  G.CALENDAR_LIMITS.requestMs = 50;
  // Google takes each new event and never answers, until the request is given up.
  g.hook = ({ method, init }) => (method === 'POST' ? new Promise((_, no) => init.signal?.addEventListener('abort', () => no(new DOMException('stopped', 'AbortError')))) : null);
  const undo = g.install();
  try {
    const got = await Promise.race([S.pushGoogle(st).then(() => 'finished', (e) => e), sleep(3000).then(() => 'still waiting')]);
    ok(got?.timedOut, `the push ${got?.message || got}`);
    // The rest are not each left to wait as long again.
    eq(g.requests.filter((x) => x.startsWith('POST')).length, 1);
    g.hook = null;
    eq((await S.pushGoogle(st)).created, 2);
  } finally { G.CALENDAR_LIMITS.requestMs = before; undo(); }
});
await test('Regression: a long block stays on Google while it runs, and a finished one stays too', async () => {
  const g = fakeGoogle({ honorWindow: true });
  const now = Date.now();
  // Deep focus: a 90-minute essay block started 70 minutes ago; a lab block marked done 5 minutes ago.
  const running = planned('essay', now - 70 * 60e3, 90, { startedAt: new Date(now - 70 * 60e3).toISOString() });
  const done = planned('lab', now - 50 * 60e3, 45, { done: true, doneAt: new Date(now - 5 * 60e3).toISOString() });
  const old = planned('lab', now - 2 * 864e5, 45, { done: true });
  const later = planned('quiz', fromNow(3));
  const st = await storePlan([old, running, done, later], { tasks: {
    essay: { id: 'essay', title: 'Essay', status: 'in_progress', pushToGoogle: true },
    lab: { id: 'lab', title: 'Lab', status: 'todo', pushToGoogle: true },
    quiz: { id: 'quiz', title: 'Quiz', status: 'todo', pushToGoogle: false }
  } });
  // What earlier pushes wrote, the quiz's block among them from before it was taken off.
  for (const s of [old, running, done, later]) g.add(pushedEvent(s));
  signIn();
  const undo = g.install();
  try {
    const r = await S.pushGoogle(st);
    eq([r.created, r.updated, r.deleted, r.errors], [0, 0, 1, []]);
    eq(itemsOn(g.events), ['essay', 'lab', 'lab']);
    // A block that ended before the days read is not added again: whether it is there cannot be told.
    const again = await G.reconcileBlocks('tok', 'primary', [{ key: `lab|${old.start}|x`, itemId: 'lab', title: 'lab', start: old.start, end: old.end }], { now: Date.now() });
    eq(again.created, 0);
  } finally { undo(); }
});
await test('Regression: a planned block with no real time is left out of what goes to Google, rather than stopping every push', () => {
  const later = planned('essay', fromNow(3));
  const st = { commitments: [], tasks: { essay: { id: 'essay', title: 'Essay', status: 'todo', pushToGoogle: true } },
    plan: { sessions: [{ ...later, id: 'x', start: 'banana', end: 'banana' }, { ...later, id: 'y', end: 'not a time' }, later] } };
  eq(R.pushableBlocks(st).map((b) => b.key), [`essay|${later.start}`]);
});
await test('Regression: changing the calendar Cadence writes to takes its events off the old one, and only its own', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2)), planned('lab', fromNow(3))]);
  signIn();
  const mine = g.add(personal);
  const undo = g.install();
  try {
    await S.pushGoogle(st);
    eq(g.events.size, 3);
    const from = await S.movePush('cadence', { then: (id) => ST.update((s) => { s.sources.google.pushCalendarId = id; return s; }) });
    eq(from, 'primary');
    eq([...g.events.keys()], [mine], 'left on the old calendar');
    eq((await ST.loadState()).sources.google.pushCalendarId, 'cadence');
    await S.pushGoogle(await ST.loadState());
    eq(itemsOn(g.cal('cadence')), ['essay', 'lab']);
  } finally { undo(); }
});
await test('Regression: if its events cannot come off the old calendar, Cadence keeps writing there', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2))]);
  signIn();
  const save = (id) => ST.update((s) => { s.sources.google.pushCalendarId = id; return s; });
  const undo = g.install();
  try {
    await S.pushGoogle(st);
    g.hook = ({ method }) => (method === 'DELETE' ? new Response('{"error":{"message":"Backend Error"}}', { status: 503 }) : null);
    const e = await S.movePush('cadence', { then: save }).catch((x) => x);
    ok(e instanceof Error && /Backend Error/.test(e.message), `moving gave ${e?.message || e}`);
    eq([(await ST.loadState()).sources.google.pushCalendarId, g.events.size], ['primary', 1]);
    // A calendar that no longer exists has nothing of Cadence's left on it.
    g.hook = ({ method, calId }) => (method === 'GET' && calId === 'primary' ? new Response('{"error":{"message":"Not Found"}}', { status: 404 }) : null);
    eq(await S.movePush('cadence', { then: save }), 'primary');
    eq((await ST.loadState()).sources.google.pushCalendarId, 'cadence');
    // Picking the main calendar by its own id, while Cadence writes to it as
    // "primary", is no change: nothing is taken off it.
    g.hook = null;
    await storePlan([planned('essay', fromNow(2))]);
    await S.movePush('me@example.com', { then: save });
    eq(g.events.size, 1);
  } finally { undo(); }
});
await test('Regression: when the student may now only read the calendar Cadence wrote to, they can still change to another', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2))], { calendar: 'family' });
  signIn();
  const save = (id) => ST.update((s) => { s.sources.google.pushCalendarId = id; return s; });
  const undo = g.install();
  try {
    await S.pushGoogle(st);
    // Google refuses every change on that calendar now. Its list of the
    // student's calendars says first that they may still edit it (so the
    // refusal was for something else), then that they may only read it.
    let role = 'writer';
    g.hook = ({ method, calId }) => (!calId ? new Response(JSON.stringify({ items: [{ id: 'me@example.com', primary: true, accessRole: 'owner' }, { id: 'family', accessRole: role }] }))
      : method === 'DELETE' ? new Response('{"error":{"message":"Forbidden"}}', { status: 403 }) : null);
    ok(await S.movePush('me@example.com', { then: save }).then(() => false, () => true), 'moved while the student could still edit that calendar');
    eq((await ST.loadState()).sources.google.pushCalendarId, 'family');
    role = 'reader';
    eq(await S.movePush('me@example.com', { then: save }).catch((e) => `threw ${e.message}`), 'family');
    eq([(await ST.loadState()).sources.google.pushCalendarId, g.cal('family').size], ['me@example.com', 1]);
  } finally { undo(); }
});
await test('Regression: removing Cadence\'s events stops on an expired sign-in, and reports any it could not remove', async () => {
  const g = fakeGoogle();
  g.add(own('a', 15)); g.add(own('b', 16)); g.add(own('c', 17));
  const undo = g.install();
  try {
    g.hook = ({ method }) => (method === 'DELETE' ? new Response('{}', { status: 401 }) : null);
    eq((await G.removeAllBlocks('tok', 'primary').catch((x) => x))?.code, 401);
    eq(g.requests.filter((x) => x.startsWith('DELETE')).length, 1, 'deletes tried after the sign-in ran out');
    // One that fails is reported after the others are tried; one Google says is gone already counts as gone.
    const [a, b] = [...g.events.keys()];
    g.hook = ({ method, id }) => (method !== 'DELETE' ? null : id === a ? Promise.reject(new TypeError('Failed to fetch'))
      : id === b ? new Response('{"error":{"message":"Resource has been deleted"}}', { status: 410 }) : null);
    const e = await G.removeAllBlocks('tok', 'primary').catch((x) => x);
    eq(e?.message, 'Failed to fetch (1 left on the calendar)');
    eq(g.events.has(a), true);
  } finally { undo(); }
});
await test('Regression: when Cadence\'s events cannot all be removed, adding is not turned off', async () => {
  const g = fakeGoogle();
  const st = await storePlan([planned('essay', fromNow(2)), planned('lab', fromNow(3))]);
  signIn();
  const off = () => ST.update((s) => { s.sources.google.push = false; return s; });
  const undo = g.install();
  try {
    await S.pushGoogle(st);
    g.hook = ({ method }) => (method === 'DELETE' ? Promise.reject(new TypeError('Failed to fetch')) : null);
    ok(await S.removePushed({ then: off }).then(() => false, () => true), 'removing said it worked');
    eq([(await ST.loadState()).sources.google.push, g.events.size], [true, 2]);
    g.hook = null;
    eq(await S.removePushed({ then: off }), 2);
    eq([(await ST.loadState()).sources.google.push, g.events.size], [false, 0]);
  } finally { undo(); }
});
await test('Regression: removing Cadence\'s events from a calendar the student deleted on Google turns adding off', async () => {
  const g = fakeGoogle();
  await storePlan([planned('essay', fromNow(2))], { calendar: 'cadence' });
  signIn();
  const off = () => ST.update((s) => { s.sources.google.push = false; return s; });
  // Google has no such calendar any more, and Cadence's events went with it.
  g.hook = ({ method, calId }) => (method === 'GET' && calId === 'cadence' ? new Response('{"error":{"message":"Not Found"}}', { status: 404 }) : null);
  const undo = g.install();
  try {
    eq(await S.removePushed({ then: off }).catch((e) => `threw ${e.message}`), 0);
    eq((await ST.loadState()).sources.google.push, false);
  } finally { undo(); }
});
G.drop();
localStorage.removeItem(ST.stateKey());

// ------------------------------------------------------------ done
const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
