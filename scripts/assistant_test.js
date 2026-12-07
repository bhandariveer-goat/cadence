// Tests for what the assistant may change (src/lib/agentllm.js toOps, and
// applyOps in src/lib/agentops.js, which every change goes through, from the
// model or from the offline reader), and for the last check made on the real
// plan after the model's changes (checkOnRealPlan).
//
// The model is a script here: it sends the tool calls a test gives it, the
// way Claude or Gemini would, and the real converse() runs them. Most cases
// are adversarial: values a model can send that look right and are not
// (25:00, 2026-02-30, weekday 7, a billion minutes, 1970), each of which used
// to be stored or quietly read as something else. Cases marked "Regression"
// failed before the fix that came with them.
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

const LLM = await import('/src/lib/agentllm.js');
const { applyOps } = await import('/src/lib/agentops.js');
const { recomputeState } = await import('/src/lib/replanner.js');
const { atRisk } = await import('/src/lib/scheduler.js');
const { DEFAULT_STATE } = await import('/src/lib/store.js');
const { dateKey } = await import('/src/lib/util.js');

// Monday, February 9 2026 at 4pm. The clock is pinned while a test runs,
// including across the awaits inside converse().
const NOW = new Date(2026, 1, 9, 16, 0);
const RealDate = Date;
async function pinned(fn) {
  const fixed = +NOW;
  class Pinned extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(fixed); }
    static now() { return fixed; }
  }
  globalThis.Date = Pinned;
  try { return await fn(); } finally { globalThis.Date = RealDate; }
}

/** A student's week: school 8:30 to 3:30, bed 10:30, a lab report due tomorrow morning and an essay due Friday. */
function week(extra = {}) {
  const st = structuredClone(DEFAULT_STATE);
  st.profile = { ...st.profile, name: 'Sam', onboarded: true };
  st.tasks = {
    lab: { id: 'lab', source: 'manual', title: 'Lab report', courseName: 'Chemistry', due: new Date(2026, 1, 10, 8, 0).toISOString(), status: 'todo', userEstimateMin: 150 },
    essay: { id: 'essay', source: 'manual', title: 'Essay draft', courseName: 'English', due: new Date(2026, 1, 13, 23, 59).toISOString(), status: 'todo', userEstimateMin: 120 }
  };
  Object.assign(st, extra);
  return st;
}
/** An event found in email, as the extension stores it (device-only). */
const mailEvent = (id, title, date, startTime, endTime) => ({
  id, title, source: 'mail', busy: true, kind: 'practice', mail: { date, startTime, endTime }
});
const withMail = (st, ...events) => {
  st.sources.mail = { ...st.sources.mail, enabled: true, events };
  return st;
};

/**
 * One student message, answered by a scripted model: these tool calls, then
 * a closing sentence. Returns converse()'s result, the tool results the model
 * was sent back, and the whole conversation.
 */
async function ask(state, calls, { text = 'please do it' } = {}) {
  return pinned(async () => {
    recomputeState(state);
    const replies = [
      { content: calls.map(([name, input], i) => ({ type: 'tool_use', id: `c${i}`, name, input })), stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Done, I changed that.' }], stop_reason: 'end_turn' }
    ];
    const messages = [];
    const r = await LLM.converse({ text, state, messages, send: async () => replies.shift(), now: new Date() });
    const toolResults = (messages[2]?.content || []).map((b) => (b.is_error ? `ERROR ${b.content}` : b.content));
    return { r, toolResults, messages };
  });
}

// ============================================================ what the model sends
log('What the model sends, checked before anything changes (agentllm.js toOps)');
const st0 = week();
const refused = [
  ['an event at 25:00', 'add_event', { title: 'Party', start: '25:00', end: '26:00' }],
  ['an event that starts and ends at once (was a 24-hour block)', 'add_event', { title: 'Dentist', start: '15:00', end: '15:00', date: '2026-02-10' }],
  ['an event on weekday 7 (was a one-off today)', 'add_event', { title: 'Church', start: '18:00', end: '19:00', weekdays: [7] }],
  ['an event on February 30', 'add_event', { title: 'Trip', start: '09:00', end: '10:00', date: '2026-02-30' }],
  ['an activity on weekday 7 (was a flexible one, booked tonight)', 'add_activity', { title: 'Piano lesson', start: '10:00', end: '11:00', weekdays: [7] }],
  ['an activity at 99:99', 'add_activity', { title: 'Piano', start: '99:99', end: '10:00', weekdays: [1] }],
  ['an activity that ends before it starts', 'add_activity', { title: 'Swim', start: '18:00', end: '08:00', weekdays: [2] }],
  ['an activity a billion times a week', 'add_activity', { title: 'Piano', times_per_week: 1e9 }],
  ['an activity a billion minutes long', 'add_activity', { title: 'Piano', minutes: 1e9 }],
  ['an assignment due in 1970', 'add_assignment', { title: 'Old', due: '1970-01-01T00:00' }],
  ['an assignment due two months ago (never planned)', 'add_assignment', { title: 'Stale', due: '2025-12-01T09:00' }],
  ['an assignment due "Dec 10" (read as 2001)', 'add_assignment', { title: 'Vague', due: 'Dec 10' }],
  ['an assignment due in 9999', 'add_assignment', { title: 'Far', due: '9999-12-31T23:59' }],
  ['an assignment due February 30', 'add_assignment', { title: 'Rolled', due: '2026-02-30T10:00' }],
  ['an assignment a billion minutes long', 'add_assignment', { title: 'Huge', due: '2026-02-12T09:00', minutes: 1e9 }],
  ['an assignment minus an hour long', 'add_assignment', { title: 'Negative', due: '2026-02-12T09:00', minutes: -60 }],
  ['a change to month 13', 'set_day', { date: '2026-13-45', budget_minutes: 60 }],
  ['stopping at 25:30', 'set_day', { date: '2026-02-09', until: '25:30' }],
  ['stopping at 5:30am (took the whole day)', 'set_day', { date: '2026-02-09', until: '05:30' }],
  ['starting at 24:30', 'set_day', { date: '2026-02-09', start_at: '24:30' }],
  ['a billion minutes tonight', 'set_day', { date: '2026-02-09', budget_minutes: 1e9 }],
  ['no school on month 13', 'set_school', { no_school_dates: ['2026-13-45'] }],
  ['school starting at 99:99', 'set_school', { usual_start: '99:99' }],
  ['school ending before it starts', 'set_school', { usual_start: '15:00', usual_end: '08:00' }],
  ['bed at 25:00 (was stored, then read as 1pm)', 'set_sleep', { bed: '25:00' }],
  ['bed at 2pm', 'set_sleep', { bed: '14:00' }],
  ['waking at 10pm', 'set_sleep', { wake: '22:00' }],
  ['an estimate of a billion minutes', 'update_assignment', { id: 'lab', action: 'set_minutes', minutes: 1e9 }],
  ['moving to February 30', 'update_assignment', { id: 'lab', action: 'move_to_date', date: '2026-02-30' }],
  ['a block a billion minutes long', 'set_preferences', { block_minutes: 1e9 }],
  ['a free-time question about month 13', 'check_free', { date: '2026-13-01' }]
];
for (const [what, tool, input] of refused) {
  await test(`Regression: refuses ${what}, and says why`, () => {
    const r = LLM.toOps(tool, input, st0, NOW);
    ok(r.error && !r.ops, `accepted: ${JSON.stringify(r.ops || r.reply)}`);
  });
}
for (const [what, tool, input, check] of [
  ['an evening event on Monday and Wednesday', 'add_event', { title: 'Tutoring', start: '18:00', end: '19:00', weekdays: [1, 3] }, (op) => eq([op.start, op.days], ['18:00', [1, 3]])],
  ['an event that runs past midnight', 'add_event', { title: 'Sleepover', start: '21:00', end: '01:00', date: '2026-02-13' }, (op) => eq([op.start, op.end], ['21:00', '01:00'])],
  ['an assignment due at a time', 'add_assignment', { title: 'Quiz', due: '2026-02-12T09:00', minutes: 45, course: { name: 'x' } }, (op) => eq([op.minutes, typeof op.course], [45, 'string'])],
  ['an assignment due on a day', 'add_assignment', { title: 'Poster', due: '2026-02-12' }, (op) => eq(new Date(op.due).getHours(), 23)],
  ['late work from last week', 'add_assignment', { title: 'Late lab', due: '2026-02-03T09:00' }, (op) => ok(op.due)],
  ['staying up till 12:30', 'set_day', { date: '2026-02-09', until: '0:30' }, (op) => eq(op.until, '00:30')],
  ['only until 11 on Saturday', 'set_day', { date: '2026-02-14', until: '11:00' }, (op) => eq(op.until, '11:00')],
  ['bed at 12:30am', 'set_sleep', { bed: '00:30', wake: '7:15' }, (op) => eq([op.bed, op.wake], ['00:30', '07:15'])],
  ['an activity twice a week', 'add_activity', { title: 'Piano', times_per_week: 2, minutes: 30 }, (op) => eq([op.mode, op.sessions, op.minutes], ['flexible', 2, 30])]
]) {
  await test(`accepts ${what}`, () => {
    const r = LLM.toOps(tool, input, st0, NOW);
    ok(r.ops?.length === 1, r.error || 'no op');
    check(r.ops[0]);
  });
}

// ============================================================ the last check
log('\nEvery change checks its own values (agentops.js applyOps), from the model or the offline reader');
for (const [what, op] of [
  ['an event that starts and ends at once', { kind: 'event', title: 'X', start: '15:00', end: '15:00', dates: ['2026-02-10'] }],
  ['an event on weekday 9', { kind: 'event', title: 'X', start: '15:00', end: '16:00', days: [9] }],
  ['bed at 25:00', { kind: 'sleep', bed: '25:00' }],
  ['stopping at 5:30am', { kind: 'day', dates: ['2026-02-09'], until: '05:30' }],
  ['a change for month 13', { kind: 'day', dates: ['2026-13-45'], budgetMin: 60 }],
  ['school at 99:99', { kind: 'school', start: '99:99' }],
  ['no school on February 30', { kind: 'school', offDates: ['2026-02-30'] }],
  ['an assignment due "banana"', { kind: 'task', title: 'X', due: 'banana' }],
  ['an assignment due in 1970', { kind: 'task', title: 'X', due: '1970-01-01T00:00:00Z' }],
  ['a set-time activity that ends before it starts', { kind: 'activity', title: 'X', mode: 'fixed', days: [1], start: '18:00', end: '08:00' }],
  ['an estimate of a billion minutes', { kind: 'estimate', taskId: 'lab', minutes: 1e9 }]
]) {
  await test(`Regression: refuses ${what}, changing nothing`, () => {
    const st = week();
    const before = JSON.stringify(st);
    eq(applyOps(st, [op], NOW), []);
    eq(JSON.stringify(st), before, 'the plan changed');
  });
}
await test('a refused change leaves the others in the same reply made', () => {
  const st = week();
  const done = applyOps(st, [{ kind: 'sleep', bed: '25:00' }, { kind: 'estimate', taskId: 'essay', minutes: 90 }], NOW);
  eq(done.map((o) => o.kind), ['estimate']);
  eq(st.tasks.essay.userEstimateMin, 90);
});

// ============================================================ the real plan
log('\nThe last check on the real plan, with the events found in email the model never sees');
await test('Regression: a stop time that is fine without email events, and not with them, is moved later on the real plan', async () => {
  // Practice from 7 to 9 tonight came in by email; the model cannot see it.
  // On its copy, stopping at 9 fits the lab report due at 8 tomorrow.
  const st = withMail(week(), mailEvent('mail_p', 'Practice', '2026-02-09', '19:00', '21:00'));
  const { r, toolResults, messages } = await ask(st, [['set_day', { date: '2026-02-09', until: '21:00', preview: false }]], { text: 'I want to stop at 9 tonight' });
  ok(!toolResults[0].startsWith('ERROR'), toolResults[0]);
  ok(r.next, 'nothing changed');
  const late = atRisk(r.next.plan).filter((u) => u.taskId === 'lab');
  eq(late, [], 'the lab report is late on the real plan');
  ok(r.ops.some((o) => o.kind === 'day' && o.until && o.until !== '21:00'), 'no later stop time was added');
  ok(/from your email/.test(r.text), r.text);
  ok(r.chips.some((c) => /Keep my 9pm limit/.test(c.label)), JSON.stringify(r.chips));
  ok(!JSON.stringify(messages).includes('from your email'), 'the note was sent to the model');
  ok(!JSON.stringify(messages).includes('Practice'), 'the email event reached the model');
});
await test('Regression: an event the model adds on top of one found in email is pointed out, with its times', async () => {
  const st = withMail(week(), mailEvent('mail_m', 'Practice moved to 5', '2026-02-10', '17:00', '18:30'));
  const { r, messages } = await ask(st, [['add_event', { title: 'Study group', start: '17:00', end: '18:00', date: '2026-02-10', preview: false }]]);
  ok(r.next.busy.some((b) => b.title === 'Study group'), 'the event was not added');
  ok(/Study group tomorrow at 5pm overlaps an event found in your email \(5pm to 6:30pm\)/.test(r.text), r.text);
  ok(!JSON.stringify(messages).includes('Practice moved'), 'the email event reached the model');
  ok(!r.text.includes('Practice moved'), 'the note names the email event');
});
await test('an event that does not touch email events gets no note', async () => {
  const st = withMail(week(), mailEvent('mail_m', 'Practice', '2026-02-10', '17:00', '18:30'));
  const { r } = await ask(st, [['add_event', { title: 'Study group', start: '19:00', end: '20:00', date: '2026-02-10', preview: false }]]);
  eq(r.text, 'Done, I changed that.');
});
await test('Regression: a bedtime of 25:00 from the model goes back to it as an error, and nothing changes', async () => {
  const st = week();
  const { r, toolResults } = await ask(st, [['set_sleep', { bed: '25:00', preview: false }]]);
  ok(/^ERROR bed must be a bedtime/.test(toolResults[0]), toolResults[0]);
  eq(r.next, null);
  eq(st.sleep.bed, '22:30');
});
await test('the student\'s plan is untouched until the reply is done, and a change is made once', async () => {
  const st = week();
  await pinned(async () => recomputeState(st));
  const before = JSON.stringify(st.tasks);
  const { r } = await ask(st, [['update_assignment', { id: 'essay', action: 'set_minutes', minutes: 90, preview: false }], ['set_sleep', { bed: '23:00', preview: false }]]);
  eq(JSON.stringify(st.tasks), before, 'converse changed the plan it was given');
  eq([r.next.tasks.essay.userEstimateMin, r.next.sleep.bed], [90, '23:00']);
  eq(r.ops.filter((o) => o.kind === 'estimate').length, 1);
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
