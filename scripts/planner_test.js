// Invariant tests for the planner (src/lib/scheduler.js and the pipeline
// around it in src/lib/replanner.js): the rules every plan must keep, checked
// on hundreds of random weeks, after each thing a student does, and on weeks
// built to break them.
//
// The random weeks come from a fixed seed, so a failure names the seed and
// can be replayed exactly: plannerCase(seed) builds the same week every time.
// Each week is planned at a pinned moment (the clock is replaced while the
// planner runs), so the result does not depend on when the test is run.
//
// The rules, from what a student needs a plan to be:
//   1  no two blocks of work at the same time
//   2  no block on top of anything busy (school, an event, an activity)
//   3  no block outside the hours the day has for work
//   4  no more work for anything than it still needs
//   5  nothing for an assignment that is done
//   6  a day carries no more than its limit (or the number the student set
//      for it) unless the plan says that day was stretched
//   7  nothing planned in the past
//   8  every open assignment is planned in full, or listed as not fitting
//   9  every block is a real time span: no NaN, no Invalid Date
//  10  planning the same week twice gives the same plan, with nothing doubled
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

const { plannerCase, planProblems, plan, shape, clock } = await import('/scripts/planner_cases.js');

// ============================================================ random weeks
log('Random weeks, each checked against every rule');
const SEEDS = 300;
await test(`${SEEDS} random weeks keep every rule`, () => {
  const failures = [];
  for (let seed = 1; seed <= SEEDS && failures.length < 6; seed++) {
    const c = plannerCase(seed);
    try {
      plan(c);
      const bad = planProblems(c.st, c.now);
      if (bad.length) failures.push(`seed ${seed} (planned ${clock(c.now)}): ${bad.slice(0, 3).join('; ')}`);
    } catch (e) { failures.push(`seed ${seed} threw ${e.message}`); }
  }
  if (failures.length) throw new Error(`\n      ${failures.join('\n      ')}`);
});
await test('planning the same week again changes nothing and doubles nothing', () => {
  const failures = [];
  for (let seed = 1; seed <= 60 && failures.length < 4; seed++) {
    const c = plannerCase(seed);
    plan(c);
    const first = shape(c.st);
    plan(c);
    plan(c);
    const third = shape(c.st);
    if (JSON.stringify(first) !== JSON.stringify(third)) failures.push(`seed ${seed}: ${first.length} blocks, then ${third.length}`);
  }
  if (failures.length) throw new Error(failures.join('; '));
});

// ============================================================ weeks built to break a rule
// Each of these failed before the fix that came with it ("Regression").
const { recomputeState, allBusy, blocksTime } = await import('/src/lib/replanner.js');
const { DEFAULT_STATE } = await import('/src/lib/store.js');
const { workWindows, eveningOf } = await import('/src/lib/daymodel.js');
const { settleBlock, currentBlock, nextDayBlock, atRisk } = await import('/src/lib/scheduler.js');
const { newCommitment } = await import('/src/lib/habits.js');
const { atMoment } = await import('/src/site/evening.js');
const { spanOn, dateKey, MIN } = await import('/src/lib/util.js');
const C = await import('/src/lib/clock.js');
const calendarLib = await import('/src/lib/calendar.js');

/** A student's week: school 8:30 to 3:30 on weekdays, bed at 10:30. */
function week(extra = {}) {
  const st = structuredClone(DEFAULT_STATE);
  st.profile = { ...st.profile, name: 'Test', onboarded: true };
  st.account = { ...st.account, mode: 'local', name: 'Test' };
  return Object.assign(st, extra);
}
const at = (mo, d, h = 0, mi = 0) => new Date(2026, mo - 1, d, h, mi);
const task = (id, est, due, more = {}) => ({ id, title: id, courseName: 'Biology', source: 'manual', status: 'todo', due: due ? due.toISOString() : null, userEstimateMin: est, ...more });
const planAt = (now, st) => atMoment(now, () => recomputeState(st));
const todo = (st, f = () => true) => st.plan.sessions.filter((s) => !s.done && f(s));
const hm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const minutesOn = (st, key) => st.plan.sessions.filter((s) => (s.day || dateKey(new Date(s.start))) === key).reduce((a, s) => a + s.minutes, 0);
const overlapping = (list) => {
  const xs = list.map((s) => [+new Date(s.start), +new Date(s.end), s]).sort((a, b) => a[0] - b[0]);
  return xs.slice(1).filter((x, i) => x[0] < xs[i][1]).map((x) => hm(x[2].start));
};

log('\nLarge weeks');
// How long a re-plan takes as a term fills up, with practice three times a
// week, a Saturday job, a daily violin goal and forty other events in two
// weeks. Recorded in the log; the limit is generous, only there to catch a
// change that makes planning many times slower.
for (const n of [25, 50, 100, 250, 500]) {
  await test(`plans ${n} assignments in reasonable time`, () => {
    const c = plannerCase(4242, { tasks: n });
    const t = performance.now();
    plan(c);
    const ms = Math.round(performance.now() - t);
    log(`        ${n} assignments: ${ms} ms, ${c.st.plan.sessions.length} blocks`);
    ok(ms < 8000, `took ${ms} ms`);
    eq(planProblems(c.st, c.now), []);
  });
}

log('\nWeeks built to break a rule');
await test('Regression: an activity session with no room on its own day stays unplaced, not moved to another day', () => {
  // Monday evening is taken; Monday's piano session used to be booked days
  // later by the "after the due date" pass, a second piano session that day.
  const st = week({
    commitments: [newCommitment({ id: 'piano', kind: 'practice', title: 'Piano', schedule: { mode: 'flexible' }, target: { sessions: 3, minutes: 45 }, days: [1, 3, 5] })],
    busy: [{ id: 'b', title: 'Recital', source: 'manual', start: at(2, 9, 15, 30).toISOString(), end: at(2, 9, 23, 0).toISOString() }]
  });
  planAt(at(2, 9, 12), st);
  eq(todo(st, (s) => s.taskId === 'c_piano_2026-02-09').length, 0, 'Monday\'s session planned somewhere');
  ok(st.plan.unplaced.some((u) => u.commitmentId === 'piano'), 'not listed as without room');
  const perDay = {};
  for (const s of todo(st, (x) => x.commitmentId === 'piano')) perDay[dateKey(new Date(s.start))] = (perDay[dateKey(new Date(s.start))] || 0) + s.minutes;
  ok(Object.values(perDay).every((m) => m <= 45), `a day with more than one session: ${JSON.stringify(perDay)}`);
});
await test('Regression: "ninety minutes tonight" holds after midnight when bed is late', () => {
  // Blocks after midnight used to count against tomorrow, so tonight went
  // past the number the student set.
  // The evening starts at 10:30, so its ninety minutes run out just after
  // midnight, when the date (and, before the fix, the day counted) changes.
  const st = week({
    dayOverrides: { '2026-02-09': { budgetMin: 90, until: '01:00' } },
    busy: [{ id: 'b', title: 'Practice', source: 'manual', start: at(2, 9, 15, 30).toISOString(), end: at(2, 9, 22, 30).toISOString() }],
    tasks: { a: task('a', 240, at(2, 13, 9)), b: task('b', 240, at(2, 13, 9)) }
  });
  planAt(at(2, 9, 16), st);
  ok(minutesOn(st, '2026-02-09') <= 90, `tonight carries ${minutesOn(st, '2026-02-09')} min`);
  eq(todo(st, (s) => +new Date(s.start) >= +at(2, 9, 22) && +new Date(s.start) < +at(2, 10, 5)).map((s) => hm(s.start)), ['22:30', '23:25'], 'tonight\'s blocks');
});
await test('Regression: after midnight, the rest of last night\'s window is still used', () => {
  // At 12:05am with bed at 1:30, work due at 8am was planned for the next afternoon, late.
  const st = week({ sleep: { bed: '01:30', wake: '07:00' }, tasks: { a: task('a', 30, at(2, 10, 8)) } });
  planAt(at(2, 10, 0, 5), st);
  eq(todo(st).map((s) => hm(s.start)), ['00:15']);
  eq(st.plan.late, []);
});
await test('Regression: "I can stay up till 1 tonight" still holds at 12:30am', () => {
  const st = week({ dayOverrides: { '2026-02-09': { until: '01:00' } }, tasks: { a: task('a', 20, at(2, 10, 8)) } });
  planAt(at(2, 10, 0, 30), st);
  ok(st.dayOverrides['2026-02-09'], 'last night\'s change was dropped at midnight');
  eq(todo(st).map((s) => hm(s.start)), ['00:30']);
  eq(eveningOf(st, at(2, 10, 0, 30)), '2026-02-09', 'whose evening 12:30am is');
});
await test('Regression: a block started early runs from when it was started, with nothing booked on top of it', () => {
  const st = week({ tasks: { a: task('a', 90, at(2, 12, 9)), b: task('b', 90, at(2, 12, 9)) } });
  planAt(at(2, 9, 15), st);
  const later = todo(st).find((s) => s.taskId === 'a' && +new Date(s.start) > +at(2, 9, 17));
  ok(later, 'no later block to start early');
  later.startedAt = at(2, 9, 16, 0).toISOString();
  planAt(at(2, 9, 16, 5), st);
  const running = st.plan.sessions.find((s) => s.startedAt);
  eq(hm(running.start), '16:00');
  eq(overlapping(st.plan.sessions.filter((s) => !s.done)), [], 'blocks on top of each other');
});
await test('Regression: the last few minutes of an assignment are planned exactly, and a five-minute task at all', () => {
  const st = week({ tasks: { a: task('a', 12, at(2, 12, 9)), b: task('b', 7, at(2, 12, 9)), c: task('c', 72, at(2, 12, 9)) } });
  planAt(at(2, 9, 12), st);
  const sum = (id) => todo(st, (s) => s.taskId === id).reduce((a, s) => a + s.minutes, 0);
  eq([sum('a'), sum('b'), sum('c')], [12, 7, 72]);
  eq(atRisk(st.plan), []);
});
await test('a small task with no time anywhere is listed, not dropped without a word', () => {
  const st = week({ tasks: { a: task('a', 7, at(2, 9, 23)) }, dayOverrides: {} });
  for (let i = 0; i < 16; i++) st.dayOverrides[dateKey(new Date(2026, 1, 9 + i))] = { off: true };
  planAt(at(2, 9, 12), st);
  eq(todo(st).length, 0);
  ok(atRisk(st.plan).some((u) => u.taskId === 'a'), 'the five-minute task is in neither late nor unplaced');
});
await test('a finished block moves to when the work happened', () => {
  const early = { start: at(2, 9, 18).toISOString(), end: at(2, 9, 18, 45).toISOString(), minutes: 45, startedAt: at(2, 9, 17).toISOString() };
  settleBlock(early, at(2, 9, 17, 30));
  eq([hm(early.start), hm(early.end)], ['17:00', '17:30'], 'started early, stopped');
  const ahead = { start: at(2, 9, 20).toISOString(), end: at(2, 9, 20, 45).toISOString(), minutes: 45, actualMin: 30 };
  settleBlock(ahead, at(2, 9, 17, 30));
  eq([hm(ahead.start), hm(ahead.end)], ['17:00', '17:30'], 'ticked off before its time');
  const past = { start: at(2, 9, 16).toISOString(), end: at(2, 9, 16, 45).toISOString(), minutes: 45 };
  settleBlock(past, at(2, 9, 17, 30));
  eq([hm(past.start), hm(past.end)], ['16:00', '16:45'], 'done at its time');
});
await test('Regression: a block left done at a later time (older versions did) gets nothing booked on top of it', () => {
  const st = week({ tasks: { a: task('a', 135, at(2, 12, 9)) } });
  planAt(at(2, 9, 15), st);
  const first = todo(st)[0];
  Object.assign(first, { done: true, doneAt: at(2, 9, 15, 5).toISOString() });
  planAt(at(2, 9, 15, 10), st);
  eq(overlapping(st.plan.sessions), [], 'blocks on top of each other');
});
await test('Regression: "Mark not done" keeps the work done more than a week ago', () => {
  const st = week({ tasks: { a: task('a', 300, at(2, 20, 9)) } });
  st.plan = { sessions: [0, 1].map((i) => ({ id: `old${i}`, taskId: 'a', title: 'a', start: at(1, 29, 16 + i).toISOString(), end: at(1, 29, 16 + i, 45).toISOString(), minutes: 45, done: true })) };
  planAt(at(2, 9, 12), st);
  st.tasks.a.status = 'done';
  planAt(at(2, 9, 12, 5), st);
  st.tasks.a.status = 'todo';
  planAt(at(2, 9, 12, 10), st);
  const done = st.plan.sessions.filter((s) => s.done).reduce((a, s) => a + s.minutes, 0);
  eq([done, todo(st).reduce((a, s) => a + s.minutes, 0)], [90, 210]);
});
await test('Regression: a block still running for an assignment marked finished stops counting as running', () => {
  const st = week({ tasks: { a: task('a', 60, at(2, 12, 9)) } });
  planAt(at(2, 9, 15), st);
  todo(st)[0].startedAt = at(2, 9, 16).toISOString();
  st.tasks.a.status = 'done';
  planAt(at(2, 9, 16, 10), st);
  eq(st.plan.sessions.filter((s) => s.startedAt && !s.done).length, 0);
});

await test('Regression: a weekly event from an imported calendar file keeps blocking time months later', () => {
  const { readICS } = calendarLib;
  const text = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:tutor@x', 'SUMMARY:Tutoring', 'DTSTART:20260209T160000', 'DTEND:20260209T173000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270601T000000', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const st = week({ tasks: { a: task('a', 240, at(4, 10, 9)) } });
  // Imported on February 9, the way the Account sheet does it.
  atMoment(at(2, 9, 12), () => { const r = readICS(text, { horizonDays: 44 }); st.busy.push(...r.events); st.icsSeries = r.series; });
  ok(!st.busy.some((b) => b.start.startsWith('2026-04-06')), 'the import itself already reached April');
  planAt(at(4, 6, 12), st);
  const tutoring = st.busy.find((b) => +new Date(b.start) === +at(4, 6, 16));
  ok(tutoring, 'Monday April 6 tutoring is not busy time');
  const clash = todo(st).filter((s) => +new Date(s.start) < +at(4, 6, 17, 30) && +new Date(s.end) > +at(4, 6, 16));
  eq(clash.map((s) => hm(s.start)), [], 'blocks during tutoring');
  ok(!st.busy.some((b) => b.uid === 'tutor@x' && +new Date(b.end) < +at(3, 29)), 'old tutoring times were kept');
  const count = st.busy.length;
  planAt(at(4, 6, 12, 5), st);
  eq(st.busy.length, count, 'times added twice');
});

log('\nWhat blocks time');
for (const [what, e, want] of [
  ['an event at a time', { source: 'ics', start: 'x', end: 'y' }, true],
  ['an event marked free', { source: 'ics', transparent: true }, false],
  ['a declined invitation', { source: 'google', busy: false }, false],
  ['Cadence\'s own block on Google Calendar', { source: 'google', busy: true, mine: true }, false],
  ['an all-day holiday in a calendar file', { source: 'ics', allDay: true }, false],
  ['an all-day trip marked busy in a calendar file', { source: 'ics', allDay: true, opaque: true }, true],
  ['an all-day tournament marked busy on Google', { source: 'google', allDay: true, opaque: true, busy: true }, true],
  ['an all-day event marked busy in an Outlook link', { source: 'outlookFeed', allDay: true, opaque: true }, true],
  ['an all-day Canvas event', { source: 'canvasFeed', allDay: true, opaque: true }, false],
  ['an all-day event found in email', { source: 'mail', allDay: true, busy: true, opaque: true }, false]
]) await test(`${what} ${want ? 'blocks' : 'does not block'} time`, () => eq(blocksTime(e), want));
await test('Regression: an imported calendar file\'s all-day birthday and "free" events leave the evening free', () => {
  const tue = dateKey(at(2, 10));
  const st = week({
    tasks: { a: task('a', 300, at(2, 14, 9)) },
    busy: [
      { id: 'i1', title: 'Birthday', source: 'ics', allDay: true, start: at(2, 10).toISOString(), end: at(2, 11).toISOString() },
      { id: 'i2', title: 'Library open', source: 'ics', transparent: true, start: at(2, 11, 15).toISOString(), end: at(2, 11, 22).toISOString() },
      { id: 'i3', title: 'Tournament', source: 'ics', allDay: true, opaque: true, start: at(2, 12).toISOString(), end: at(2, 13).toISOString() }
    ]
  });
  planAt(at(2, 9, 12), st);
  const days = new Set(todo(st).map((s) => dateKey(new Date(s.start))));
  ok(days.has(tue), 'nothing on the birthday');
  ok(days.has(dateKey(at(2, 11))), 'nothing on the day of the free event');
  ok(!days.has(dateKey(at(2, 12))), 'work planned on the tournament day');
});
await test('Regression: Cadence\'s own blocks read back from Google Calendar do not move the plan', () => {
  const st = week({ tasks: { a: task('a', 90, at(2, 12, 9)) } });
  planAt(at(2, 9, 12), st);
  const before = todo(st).map((s) => s.start);
  st.sources.google = { ...st.sources.google, enabled: true, events: todo(st).map((s, i) => ({ id: `g${i}`, title: s.title, start: s.start, end: s.end, source: 'google', busy: true, mine: true })) };
  planAt(at(2, 9, 12), st);
  eq(todo(st).map((s) => s.start), before);
});

log('\nClock times, dates and minutes (src/lib/clock.js)');
await test('clock times are real ones', () => {
  eq(['7:05', '07:05', '0:00', '23:59', '24:00', '25:00', '7:5', '12:60', '7pm', '', null, '1:2:3'].map(C.clockTime),
    ['07:05', '07:05', '00:00', '23:59', '00:00', null, null, null, null, null, null, null]);
});
await test('dates are on the calendar', () => {
  eq(['2026-02-28', '2028-02-29', '2026-02-29', '2026-02-30', '2026-13-01', '2026-2-3', 'x'].map(C.calendarDate),
    ['2026-02-28', '2028-02-29', null, null, null, null, null]);
});
await test('minutes are whole and sane', () => {
  eq([45, '45', 12.5, '4a', -5, 0, Infinity, NaN, 100000, null, true].map((v) => C.wholeMinutes(v)),
    [45, 45, 13, null, null, null, null, null, null, null, null]);
});
await test('Regression: a saved time that is not real is read as the usual one, not as a week with no time', () => {
  const mon = at(2, 9);
  eq(workWindows(week({ sleep: { bed: '06:00', wake: '07:00' } }), mon), [{ start: '15:50', end: '22:00' }], 'bed at 6am');
  eq(workWindows(week({ sleep: { bed: '7:5', wake: '07:00' } }), mon), [{ start: '15:50', end: '22:00' }], 'bed 7:5');
  eq(workWindows(week({ school: { ...DEFAULT_STATE.school, end: '25:00' } }), mon), [{ start: '15:50', end: '22:00' }], 'school out at 25:00');
  eq(workWindows(week({ dayOverrides: { '2026-02-09': { startAt: '24:30' } } }), mon), [{ start: '15:50', end: '22:00' }], 'start at 24:30');
  eq(workWindows(week({ dayOverrides: { '2026-02-09': { until: '05:30' } } }), mon), [{ start: '15:50', end: '22:00' }], 'until 5:30am');
  eq(workWindows(week({ dayOverrides: { '2026-02-09': { until: '01:00' } } }), mon), [{ start: '15:50', end: '01:00' }], 'until 1am');
  eq(workWindows(week({ dayOverrides: { '2026-02-14': { until: '11:00' } } }), at(2, 14)), [{ start: '09:30', end: '11:00' }], 'only until 11 on Saturday');
});
await test('Regression: an estimate saved as text, a fraction or a huge number plans sensibly', () => {
  const st = week({ tasks: { a: task('a', '45', at(2, 12, 9)), b: task('b', 100000, at(2, 20, 9)), c: task('c', 12.5, at(2, 12, 9)), d: task('d', 30, null, { due: 'banana' }) } });
  planAt(at(2, 9, 12), st);
  eq([st.tasks.a.estimateMin, st.tasks.b.estimateMin, st.tasks.c.estimateMin, st.tasks.d.due], [45, 6000, 13, null]);
  ok(todo(st).every((s) => Number.isInteger(s.minutes)), 'a block of part of a minute');
});
await test('Regression: one activity with a broken time does not stop the plan', () => {
  const st = week({
    commitments: [newCommitment({ id: 'x', title: 'Broken', schedule: { mode: 'fixed', days: [1, 2], start: '7pm' } }),
      newCommitment({ id: 'y', title: 'Swim', schedule: { mode: 'fixed', days: [1], start: '16:00', end: '17:00' } })],
    tasks: { a: task('a', 30, at(2, 10, 9)) }
  });
  planAt(at(2, 9, 12), st);
  ok(todo(st).length > 0, 'nothing planned');
  ok(atMoment(at(2, 9, 12), () => allBusy(st)).some((b) => b.title === 'Swim'), 'the working activity was lost');
});
await test('Regression: on the night clocks spring forward, a window ending at 2:30am ends at 2:30am', () => {
  const [s, e] = spanOn(new Date(2026, 2, 8), '23:00', '02:30');
  eq([s.getDate(), s.getHours(), e.getDate(), e.getHours(), e.getMinutes()], [8, 23, 9, 2, 30]);
});

log('\nWhat Today shows near midnight');
await test('Regression: at 11:30pm, tonight\'s 12:20am block is next, and tomorrow\'s head start is tomorrow\'s', () => {
  const st = week({ sleep: { bed: '01:30', wake: '07:00' } });
  const block = (id, s, e, day) => ({ id, taskId: 'a', title: id, start: s.toISOString(), end: e.toISOString(), minutes: (e - s) / MIN, done: false, day });
  st.plan = { sessions: [block('A', at(2, 9, 22, 30), at(2, 9, 23, 15), '2026-02-09'), block('B', at(2, 10, 0, 20), at(2, 10, 1, 0), '2026-02-09'), block('C', at(2, 10, 15, 50), at(2, 10, 16, 35), '2026-02-10')] };
  eq(currentBlock(st, at(2, 9, 23, 30))?.id, 'B');
  eq(nextDayBlock(st, at(2, 9, 23, 30))?.id, 'C');
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
