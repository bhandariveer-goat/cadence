// Unit tests for the logic modules no other page imports: what to do first
// (src/lib/priority.js), saved chats (src/lib/chats.js), the Groq translation
// (src/lib/groq.js), what Cadence remembers (src/lib/memory.js) and assignment
// guides (src/lib/guide.js).
//
// Black-box cases come from what each function promises; white-box cases from
// reading the code (the edges of each branch); adversarial cases from what
// broken or hostile input could look like.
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

const P = await import('/src/lib/priority.js');
const C = await import('/src/lib/chats.js');
const Q = await import('/src/lib/groq.js');
const M = await import('/src/lib/memory.js');
const G = await import('/src/lib/guide.js');
const { DEFAULT_STATE, useBucket } = await import('/src/lib/store.js');
const { EMAIL_TOOL } = await import('/src/lib/agentspec.js');
const { CONFIG } = await import('/src/config.js');

const DAY = 86400000, HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const state = () => structuredClone(DEFAULT_STATE);

// ============================================================ priority.js
log('What to do first (src/lib/priority.js)');
await test('work more than 30 days late is stale, 29 days late is not', () => {
  const now = Date.now();
  eq([P.isStale({ due: iso(now - 31 * DAY) }, now), P.isStale({ due: iso(now - 29 * DAY) }, now), P.isStale({}, now)], [true, false, false]);
});
await test('the deadline aimed for is 12 hours before the due date, or the buffer the student set', () => {
  const now = new Date(), due = new Date(+now + 3 * DAY);
  eq(+due - +P.effectiveDeadline(due, 60, { now }), 12 * HOUR);
  eq(+due - +P.effectiveDeadline(due, 60, { now, settings: { bufferHours: 2 } }), 2 * HOUR);
});
await test('a buffer that is already past is given up, late work gets a week, and a practice keeps its day', () => {
  const now = new Date();
  const soon = new Date(+now + 2 * HOUR), late = new Date(+now - DAY), game = new Date(+now + DAY);
  eq(+P.effectiveDeadline(soon, 60, { now }), +soon);
  eq(+P.effectiveDeadline(late, 60, { now }) - +now, 7 * DAY);
  eq(+P.effectiveDeadline(game, 60, { now, noBuffer: true }), +game);
});
await test('a task with no due date scores low and is never late', () => {
  const s = P.scoreTask({ title: 'x' }, { availability: {}, busy: [], settings: {} });
  eq([s.band, s.startBy, s.score], ['later', null, 0.25]);
  ok(P.scoreTask({ pinned: true }, {}).score > s.score, 'a pinned task should score higher');
});
await test('past-due work is in "catch up", behind work due today', () => {
  const free = { availability: { mode: 'all' }, busy: [], settings: {} };
  const ranked = P.prioritize([
    { id: 'late', title: 'late', due: iso(Date.now() - DAY), estimateMin: 30 },
    { id: 'soon', title: 'soon', due: iso(Date.now() + 3 * HOUR), estimateMin: 120 }
  ], free);
  eq(ranked.find((t) => t.id === 'late').priority.band, 'catchup');
  eq(ranked[0].id, 'soon');
});
await test('a big assignment outranks a small one due the same day', () => {
  const due = iso(Date.now() + 2 * DAY);
  const ranked = P.prioritize([
    { id: 'small', due, estimateMin: 15, points: 5 },
    { id: 'big', due, estimateMin: 300, points: 100 }
  ], { availability: {}, busy: [], settings: {} });
  eq(ranked.map((t) => t.id), ['big', 'small']);
});

// =============================================================== chats.js
log('Saved chats (src/lib/chats.js)');
useBucket('demo');
const chatKey = C.CHAT_KEYS[1];
const kept = C.CHAT_KEYS.map((k) => [k, localStorage.getItem(k)]);
const chat = (id, extra = {}) => ({ id, title: id, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', thread: [{ role: 'you', text: 'hi' }], messages: [], ...extra });
await test('a chat is named after the first thing said, cut at a word, and outline mode keeps its secret', () => {
  eq(C.titleFor([{ role: 'agent', text: 'x' }, { role: 'you', text: '  I   am tired ' }]), 'I am tired');
  eq(C.titleFor([]), 'New chat');
  eq(C.titleFor([{ role: 'you', text: '/secret essay on Rome' }]), 'Outline mode');
  const long = C.titleFor([{ role: 'you', text: 'word '.repeat(30) }]);
  ok(long.endsWith('…') && long.length <= 61, long);
});
await test('what is saved comes back, with no undo snapshots and no model messages for other chats', () => {
  C.saveChats({ current: 'a', list: [
    chat('a', { thread: [{ role: 'agent', text: 'done', snapshot: { plan: 1 } }], messages: [{ role: 'user', content: 'x' }] }),
    chat('b', { messages: [{ role: 'user', content: 'y' }] })
  ] });
  const got = C.loadChats();
  const [a, b] = ['a', 'b'].map((id) => got.list.find((c) => c.id === id));
  eq([got.current, a.thread[0].snapshot, a.thread[0].undoable, a.messages.length, b.messages.length], ['a', undefined, false, 1, 0]);
});
await test('the text of emails the assistant read is never written down', () => {
  const messages = [
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: EMAIL_TOOL.name, input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'SECRET EMAIL BODY' }] }
  ];
  C.saveChats({ current: 'a', list: [chat('a', { messages })] });
  ok(!localStorage.getItem(chatKey).includes('SECRET EMAIL BODY'));
  ok(messages[1].content[0].content === 'SECRET EMAIL BODY', 'the chat in memory is left as it was');
});
await test('broken storage reads as no chats, and "current" must be a chat that exists', () => {
  localStorage.setItem(chatKey, '{not json');
  eq(C.loadChats(), { current: null, list: [] });
  localStorage.setItem(chatKey, JSON.stringify({ current: 'gone', list: [chat('a'), null, { id: 5 }] }));
  eq([C.loadChats().current, C.loadChats().list.length], [null, 1]);
});
await test('only the newest 30 chats are kept, export has no model messages, and clearing removes them', () => {
  const list = Array.from({ length: 40 }, (_, i) => chat(`c${i}`, { updatedAt: iso(i * 1000), messages: [{ role: 'user', content: 'x' }] }));
  C.saveChats({ current: null, list });
  const got = C.loadChats().list;
  eq([got.length, got[0].id], [C.MAX_CHATS, 'c39']);
  ok(C.exportChats().every((c) => !('messages' in c)));
  C.clearChats();
  eq(C.loadChats().list, []);
});
await test('chat ids do not repeat', () => ok(new Set(Array.from({ length: 200 }, C.newChatId)).size === 200));
for (const [k, v] of kept) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }

// ================================================================ groq.js
log('The Groq translation (src/lib/groq.js)');
await test('a request puts the instructions first and keeps gpt-oss reasoning out of the reply', () => {
  const r = Q.groqRequest([{ role: 'user', content: 'hi' }]);
  eq([r.model, r.messages[0].role, r.messages[1], r.parallel_tool_calls], [Q.GROQ_MODEL, 'system', { role: 'user', content: 'hi' }, false]);
  eq([r.include_reasoning, r.reasoning_effort], [false, 'low']);
  eq(Q.reasoningFor('llama-3'), {});
});
await test('the email tool is offered only when both the server and the site setting allow it', () => {
  const names = (email) => Q.groqRequest([], Q.GROQ_MODEL, { email }).tools.map((t) => t.function.name);
  const was = CONFIG.emailToAssistant;
  try {
    CONFIG.emailToAssistant = false;
    ok(!names(true).includes(EMAIL_TOOL.name), 'off in the site settings');
    CONFIG.emailToAssistant = true;
    ok(!names(false).includes(EMAIL_TOOL.name), 'the server did not ask');
    ok(names(true).includes(EMAIL_TOOL.name));
  } finally { CONFIG.emailToAssistant = was; }
});
await test('tool calls and results become Chat Completions messages, and another model\'s blocks are left out', () => {
  const r = Q.groqRequest([
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }, { type: 'tool_use', id: 'a', name: 'f', input: { n: 1 } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'bad', is_error: true }, { type: 'text', text: 'ok then' }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'only' }] }
  ]);
  eq(r.messages.slice(1), [
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'f', arguments: '{"n":1}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'Error: bad' },
    { role: 'user', content: 'ok then' }
  ]);
});
await test('a reply comes back in Cadence\'s shape, with thinking removed', () => {
  const reply = (message, finish_reason) => Q.fromGroq({ choices: [{ message, finish_reason }] }, () => 'x');
  eq(reply({ content: '<think>hm</think> Done.' }, 'stop'), { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' });
  eq(reply({ tool_calls: [{ function: { name: 'f', arguments: 'not json' } }] }, 'tool_calls'), { content: [{ type: 'tool_use', id: 'local_x', name: 'f', input: {} }], stop_reason: 'tool_use' });
  eq([reply({ content: 'a' }, 'length').stop_reason, reply({ content: '' }, 'content_filter').stop_reason], ['max_tokens', 'refusal']);
});
await test('an empty, half-made or surprising reply is an error, never a crash', () => {
  for (const bad of [null, {}, { choices: [] }, { choices: [{ message: 'x' }] }]) eq(Q.fromGroq(bad).stop_reason, 'error');
  eq(Q.fromGroq({ choices: [{ message: { tool_calls: [{ function: { name: '' } }] }, finish_reason: 'tool_calls' }] }).stop_reason, 'error');
  eq(Q.fromGroq({ choices: [{ message: { content: 'a' }, finish_reason: 'weird' }] }).stop_reason, 'error');
});

// ============================================================== memory.js
log('What Cadence remembers (src/lib/memory.js)');
await test('a missing or broken memory record is filled in', () => {
  const s = { memory: { notes: 'x', seen: null } };
  const m = M.memoryOf(s);
  eq([m.learn, m.notes, m.seen.starts, m.ignore], [true, [], [], {}]);
});
await test('notes drop "remember that", and the same thing said twice is one note', () => {
  const s = state();
  M.addNote(s, 'remember that practice runs late on Tuesdays');
  const again = M.addNote(s, 'Practice runs late on Tuesdays.');
  eq([M.memoryOf(s).notes.length, again.refreshed], [1, true]);
  ok(M.forgetNote(s, again.note.id));
  ok(!M.forgetNote(s, again.note.id));
});
await test('contact details, links, passwords and keys are never kept', () => {
  const s = state();
  for (const bad of ['email me at a@b.com', 'call 415 555 1234 ok', 'see https://x.y', 'my password is hunter2', 'key sk-abc123']) ok(M.addNote(s, bad).error, bad);
  ok(M.addNote(s, '').error);
  ok(M.addNote(s, 'x'.repeat(200)).error);
  eq(M.memoryOf(s).notes.length, 0);
});
await test('only the newest 40 notes are kept', () => {
  const s = state();
  for (let i = 0; i < 45; i++) M.addNote(s, `note number ${i} is about subject ${i}x`);
  const notes = M.memoryOf(s).notes;
  eq([notes.length, notes[0].text.startsWith('note number 5 ')], [40, true]);
});
await test('Regression: a note that happens to start with the word "note" keeps it', () => {
  const s = state();
  const said = (t) => M.addNote(s, t).note.text;
  eq(said('note cards help me study'), 'note cards help me study');
  eq(said('Note that chem takes me longer'), 'chem takes me longer');
  eq(said('note: rehearsals move to Friday'), 'rehearsals move to Friday');
});
await test('a preference is set, changes block length and breaks, and can be cleared', () => {
  const s = state();
  const did = M.setPrefs(s, { startSchool: '16:30', firstCourse: ' AP Bio ', blockMin: 32 });
  eq([M.memoryOf(s).prefs, s.settings.sessionMaxMin, s.settings.breakMin, did.length], [{ startSchool: '16:30', firstCourse: 'AP Bio' }, 30, 5, 3]);
  M.setPrefs(s, { clear: ['block_minutes', 'school_day_start', 'first_class'] });
  eq([M.memoryOf(s).prefs, s.settings.sessionMaxMin], [{}, 45]);
});
await test('a late start is noticed only after five days of it', () => {
  const s = state();
  const start = (i) => M.observe(s, { type: 'start', school: true, planned: '16:00' }, new Date(2026, 0, 5 + i, 19, 40));
  for (let i = 0; i < 4; i++) start(i);
  const now = new Date(2026, 0, 12);
  eq(M.insights(s, now), []);
  start(4);
  const [found] = M.insights(s, now);
  eq([found.id, found.value, found.active], ['start-school', '19:30', true]);
  M.memoryOf(s).ignore['start-school'] = true;
  eq(M.planPrefs(s, now), null);
});
await test('one start a day is counted, silly focus times are ignored, and nothing is noticed with learning off', () => {
  const s = state(), now = new Date(2026, 0, 5, 19);
  M.observe(s, { type: 'start' }, now);
  M.observe(s, { type: 'start' }, now);
  M.observe(s, { type: 'focus', planned: 5, actual: 500 }, now);
  eq([M.memoryOf(s).seen.starts.length, M.memoryOf(s).seen.focus.length], [1, 0]);
  M.memoryOf(s).learn = false;
  M.observe(s, { type: 'push', course: 'Math' }, now);
  eq(M.memoryOf(s).seen.pushes.length, 0);
});
await test('a class pushed back often is planned earlier, and short blocks are noticed', () => {
  const s = state(), now = new Date(2026, 0, 20);
  for (let i = 0; i < 3; i++) M.observe(s, { type: 'push', course: 'Chemistry' }, new Date(2026, 0, 10 + i));
  for (let i = 0; i < 6; i++) M.observe(s, { type: 'focus', planned: 45, actual: 25 }, new Date(2026, 0, 10 + i));
  const p = M.planPrefs(s, now);
  eq([[...p.early], p.blockMin], [['chemistry'], 25]);
  M.clearNoticed(s);
  eq(M.insights(s, now), []);
});
await test('a speed pattern switched off is left out of the estimator', () => {
  const s = state();
  s.model = { biases: { '7::essay': { factor: 1.5, n: 3 } }, globalFactor: 1 };
  ok(M.insights(s)[0].text.includes('50% longer'));
  M.memoryOf(s).ignore['speed:7::essay'] = true;
  eq(Object.keys(M.modelFor(s).biases), []);
});
await test('a class name matches however it is typed, and the assistant gets nothing when there is nothing', () => {
  eq(M.courseKey('  AP   Bio '), 'ap bio');
  ok(M.courseIn('AP Biology Honors', 'biology') && M.courseIn('AP Bio', new Set(['ap bio'])) && !M.courseIn('', 'x'));
  eq(M.memoryView(state()), null);
});

// =============================================================== guide.js
log('Assignment guides (src/lib/guide.js)');
await test('Canvas HTML becomes plain text, with scripts gone and no element made', () => {
  const t = G.plainText('<p>Read <b>this</b></p><ul><li>one</li></ul><script>bad()</script>');
  eq(t, 'Read this\n• one');
});
await test('links are taken from the instructions, never mailto or javascript ones', () => {
  const links = G.extractLinks('<a href="/files/1">Worksheet</a><a href="javascript:x()">Click me</a><a href="mailto:a@b.c">Teacher</a><a href="https://youtu.be/1">Watch this</a>', 'https://s.instructure.com');
  eq(links.map((l) => [l.title, l.type, l.url]), [['Worksheet', 'file', 'https://s.instructure.com/files/1'], ['Watch this', 'video', 'https://youtu.be/1']]);
});
await test('textbook pointers are read from the words', () => {
  eq(G.textbookRefs('Chapters 4 to 6, section 3.9 and pages 112-130').map((r) => r.title), ['Chapters 4–6', 'Section 3.9', 'Pages 112–130']);
});
await test('how to hand it in is said in plain words', () => {
  eq([G.submissionLabel(['online_upload'], ['pdf']), G.submissionLabel(['on_paper']), G.submissionLabel([]), G.submissionLabel(['odd'])],
    ['Upload a file in Canvas (.pdf)', 'Turn it in on paper', null, null]);
});
await test('steps add up to exactly the time given, and a tiny task has one step', () => {
  const steps = [{ title: 'a', weight: 1 }, { title: 'b', weight: 3 }, { title: 'c', weight: 6 }];
  for (const total of [30, 45, 60, 120]) eq(G.fitSteps(steps, total).reduce((a, s) => a + s.minutes, 0), total);
  eq(G.fitSteps(steps, 5).length, 1);
  eq(G.fitSteps([], 60), []);
});
await test('a block is told the steps it spends real time on', () => {
  const steps = [{ title: 'Outline', minutes: 30 }, { title: 'Draft', minutes: 60 }, { title: 'Check', minutes: 10 }];
  const sessions = [{ id: '1', taskId: 't', start: '2026-01-01T10:00', minutes: 30 }, { id: '2', taskId: 't', start: '2026-01-02T10:00', minutes: 35 }];
  eq(G.stepsForSession(steps, sessions, sessions[0]).map((s) => s.title), ['Outline']);
  eq(G.stepsForSession(steps, sessions, sessions[1]).map((s) => s.title), ['Draft']);
  eq(G.describeSteps(steps), 'Outline, draft, then check');
  eq(G.describeSteps([]), '');
});
await test('a problem set guide splits the problems and says to show work', () => {
  const g = G.buildGuide({ title: 'Problem set 7: related rates', category: 'problemset', estimateMin: 60 }, { description: 'Complete 14 problems from section 3.9. Show all work.' });
  eq(g.steps.filter((s) => s.title.startsWith('Problems ')).map((s) => s.title), ['Problems 1–7', 'Problems 8–14']);
  ok(g.deliverables.some((d) => d.text === 'Show all your work'));
  ok(g.headline.includes('14 problems'), g.headline);
});
await test('every kind of assignment gets a headline and steps, even with nothing to go on', () => {
  for (const category of ['reading', 'problemset', 'essay', 'lab', 'quiz', 'discussion', 'presentation', 'project', 'admin', 'worksheet']) {
    const g = G.buildGuide({ title: 'Thing', category, estimateMin: 45 });
    ok(g.headline && g.steps.length && g.steps.reduce((a, s) => a + s.minutes, 0) === 45, category);
  }
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
