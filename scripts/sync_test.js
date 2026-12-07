// Tests for saving the plan: on this device (src/lib/store.js) and to the
// account (src/panel/core.js settle, src/lib/cloud.js), with a stand-in for
// Chrome's storage (scripts/fake_chrome.js, asynchronous like the real one)
// and a stand-in account that answers the way the real one does: a save is
// made only over the version it names, and its time is the device's.
//
// The cases come from running the sync code against several devices and
// open pages at once: two pages on one computer, an answer that never came
// back, two saves in the same millisecond, a device whose first save never
// arrived, a plan saved by a newer version of Cadence, and saved plans of an
// odd shape. It also checks that a Canvas task saved under an old key is
// moved with its progress (core.js rekeyTask). Cases marked "Regression"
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

const store = await import('/src/lib/store.js');
const cloudLib = await import('/src/lib/cloud.js');
const core = await import('/src/panel/core.js');
const ui = await import('/src/panel/ui.js');
const KEY = 'cadence.state.v1';
const stored = () => chrome.storage.local._data[KEY];

// ------------------------------------------------------------ a stand-in account
// One row, like planner_state: its data and its time. A save names the
// version it expects; one that names another is refused (cloud.js push).
const account = { at: null, data: null, pushes: 0, failNext: null };
const T = (n) => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString();
const iso = (v) => (v ? new Date(v).toISOString() : null);
function standIn() {
  return {
    signedIn: true,
    forgot: false,
    async forget() { this.signedIn = false; this.forgot = true; },
    user: () => ({ id: 'u1', email: 'kid@example.com' }),
    head: async () => account.at,
    pull: async () => (account.at ? { editedAt: account.at, data: structuredClone(account.data) } : null),
    push: async (plan, { expect = null, force = false } = {}) => {
      account.pushes++;
      const at = iso(plan.editedAt || Date.now());
      if (!force && (expect ? iso(expect) !== account.at : account.at)) throw new cloudLib.PlanChanged();
      account.at = at;
      account.data = structuredClone(cloudLib.portable(plan));
      // The account kept it, but the answer never came back (a tab closed, the network dropped).
      if (account.failNext === 'lost-answer') { account.failNext = null; throw Object.assign(new Error('Could not reach your account. Check your connection.'), { offline: true }); }
      return at;
    }
  };
}
/** This device: signed in to the account, with these tasks, last matched at `seen`. */
async function device({ tasks = {}, editedAt = T(1), seenAt = T(1), extra = {} } = {}) {
  const st = structuredClone(store.DEFAULT_STATE);
  st.account = { mode: 'cloud', id: 'u1', email: 'kid@example.com', name: 'Kid', createdAt: T(0) };
  st.profile = { ...st.profile, name: 'Kid', onboarded: true };
  st.tasks = Object.fromEntries(Object.keys(tasks).map((id) => [id, { id, title: id, status: 'todo', source: 'manual', due: null }]));
  st.editedAt = editedAt;
  st.cloud = { ...st.cloud, seenAt };
  Object.assign(st, extra);
  await store.saveState(st);
  core.app.S = await store.loadState();
  core.app.cloud = standIn();
  account.pushes = 0;
  account.failNext = null;
}
const accountHas = (tasks, at) => { account.at = at; account.data = { ...structuredClone(store.DEFAULT_STATE), tasks: Object.fromEntries(tasks.map((id) => [id, { id, title: id, status: 'todo', source: 'manual', due: null }])) }; };
const titles = (st) => Object.keys(st?.tasks || {}).sort().join(',');

// ============================================================ this device
log('Saving on this device (src/lib/store.js)');
await test('Regression: two changes saved at the same moment are both kept', async () => {
  // Each change reads the plan, changes it and writes it back. Two at once
  // (an open panel and the extension's background sync) used to each read
  // the old plan, and the second write took away the first one's change.
  await device();
  await Promise.all([
    store.update((st) => { st.profile.name = 'One'; return st; }),
    store.update((st) => { st.dayOverrides['2027-01-01'] = { off: true }; return st; }),
    store.update((st) => { st.sleep.bed = '23:00'; return st; })
  ]);
  const s = stored();
  eq([s.profile.name, !!s.dayOverrides['2027-01-01'], s.sleep.bed], ['One', true, '23:00']);
});
await test('Regression: a saved plan with an odd section still opens, with that section back to its default', async () => {
  chrome.storage.local._data[KEY] = { profile: null, settings: null, school: 'x', tasks: [{ id: 'a' }], account: null, plan: { sessions: {} }, activities: [{ title: 'Old', start: '16:00' }], sleep: { bed: '23:30', wake: '06:30' } };
  const s = await store.loadState();
  eq([typeof s.settings.sessionMaxMin, s.school.end, Array.isArray(s.tasks), s.plan, s.account.mode, s.sleep.bed], ['number', '15:30', false, null, 'none', '23:30']);
  eq(s.commitments[0].schedule.days, [], 'an old activity with no days');
  eq(store.normalize('not a plan').schema, store.STATE_SCHEMA);
  eq(store.normalize({ schema: 7 }).schema, 7, 'a newer plan keeps its number');
});

await test('Regression: a saved plan missing a section does not get the defaults\' own object, so a change to it stays in that plan', async () => {
  // An older plan had no email section. Writing an email event into the
  // loaded plan used to write it into Cadence's defaults, and from there into
  // every new plan and into what goes to the account.
  chrome.storage.local._data[KEY] = { profile: { name: 'Old', onboarded: true }, sources: { canvasFeed: { enabled: false, url: '', events: [], assignments: [] } } };
  const st = await store.loadState();
  st.sources.mail.events.push({ id: 'mail_x', title: 'Dentist' });
  st.school.end = '14:00';
  eq([store.DEFAULT_STATE.sources.mail.events.length, store.DEFAULT_STATE.school.end], [0, '15:30'], 'the defaults changed');
  eq(cloudLib.portable(store.normalize(null)).sources.mail.events, [], 'a new plan carries the email event');
});
await test('Regression: taking the account\'s plan keeps this device\'s "Add to Google Calendar" choices', async () => {
  const local = { tasks: { a: { id: 'a', pushToGoogle: true }, b: { id: 'b' } }, commitments: [{ id: 'c1', pushToGoogle: true }], sources: {}, settings: {} };
  const remote = cloudLib.portable({ ...local, tasks: { a: { id: 'a', title: 'A' }, b: { id: 'b' }, n: { id: 'n' } }, commitments: [{ id: 'c1' }, { id: 'c2' }] });
  const got = cloudLib.adopt(local, remote);
  eq([got.tasks.a.pushToGoogle, got.tasks.b.pushToGoogle, got.tasks.n.pushToGoogle, got.commitments[0].pushToGoogle, got.commitments[1].pushToGoogle], [true, undefined, undefined, true, undefined]);
});

// ============================================================ the account
log('\nSaving to the account (src/panel/core.js)');
await test('a change here is saved over the version this device last saw', async () => {
  await device({ tasks: { base: 1, essay: 1 }, editedAt: T(5), seenAt: T(1) });
  accountHas(['base'], T(1));
  eq(await core.syncDown(), true);
  eq([titles(account.data), account.at, iso(stored().cloud.seenAt)], ['base,essay', T(5), T(5)]);
});
await test('a change on the other device is taken here when nothing changed here', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  accountHas(['base', 'lab'], T(7));
  await core.syncDown();
  eq([titles(stored()), iso(stored().cloud.seenAt), stored().cloud.conflict], ['base,lab', T(7), false]);
});
await test('Regression: a page whose copy is old does not take the account\'s plan over another page\'s unsaved change', async () => {
  // Another open page added "essay" (saved here, not yet to the account);
  // this page's copy is from before that, and the phone saved "lab" since.
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  const oldCopy = structuredClone(core.app.S);
  await store.update((st) => { st.tasks.essay = { id: 'essay', title: 'essay', status: 'todo', source: 'manual' }; st.editedAt = T(3); return st; });
  core.app.S = oldCopy;
  accountHas(['base', 'lab'], T(4));
  await core.syncDown();
  eq([titles(stored()), stored().cloud.conflict], ['base,essay', 'diverged'], 'the change was written over without a word');
  eq(account.pushes, 0, 'pushed anyway');
  await core.resolvePlanConflict('device');
});
await test('Regression: two pages saving one after the other is not "changed in two places"', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  accountHas(['base'], T(1));
  // Page one adds x1 and saves it.
  await core.persist((st) => { st.tasks.x1 = { id: 'x1', title: 'x1', status: 'todo', source: 'manual' }; });
  await core.syncDown();
  // Page two, whose copy still says the account is at T(1), adds x2.
  const pageTwo = structuredClone(core.app.S);
  pageTwo.cloud.seenAt = T(1);
  await store.update((st) => { st.tasks.x2 = { id: 'x2', title: 'x2', status: 'todo', source: 'manual' }; st.editedAt = new Date(Date.now() + 5).toISOString(); return st; });
  core.app.S = pageTwo;
  await core.syncDown();
  eq([titles(account.data), stored().cloud.conflict], ['base,x1,x2', false]);
});
await test('Regression: a page that thinks it has unsaved changes another page already saved does not ask "which plan?"', async () => {
  // Another page saved this device's change to the account (stored: matched
  // at T(5)). This page's copy is from before that save.
  await device({ tasks: { base: 1, essay: 1 }, editedAt: T(5), seenAt: T(5) });
  accountHas(['base', 'essay'], T(5));
  core.app.S.cloud = { ...core.app.S.cloud, seenAt: T(1), sentAt: null, sentPrint: null };
  await core.syncDown();
  eq([stored().cloud.conflict, account.pushes], [false, 0]);
});
await test('Regression: a change another page saves while the account\'s plan is loading is not written over', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  accountHas(['base', 'lab'], T(4));
  const cloud = core.app.cloud;
  const pull = cloud.pull;
  cloud.pull = async () => {
    const got = await pull();
    await store.update((st) => { st.tasks.essay = { id: 'essay', title: 'essay', status: 'todo', source: 'manual' }; st.editedAt = T(3); return st; });
    return got;
  };
  await core.syncDown();
  eq([titles(stored()), stored().cloud.conflict], ['base,essay', 'diverged']);
  await core.resolvePlanConflict('device');
});
await test('Regression: a save the account kept, whose answer was lost, is not taken for another device\'s change', async () => {
  await device({ tasks: { base: 1, t1: 1 }, editedAt: T(5), seenAt: T(1) });
  accountHas(['base'], T(1));
  account.failNext = 'lost-answer';
  await core.syncDown();
  ok(stored().cloud.error, 'the lost answer was not noticed');
  eq(account.at, T(5), 'the account did not keep it');
  await core.syncDown();
  eq([stored().cloud.conflict, iso(stored().cloud.seenAt), stored().cloud.error], [false, T(5), null]);
});
await test('two devices saving in the same millisecond is still asked about, not taken for this one\'s own', async () => {
  await device({ tasks: { base: 1, fromHere: 1 }, editedAt: T(5), seenAt: T(1) });
  accountHas(['base'], T(1));
  account.failNext = 'lost-answer';
  await core.syncDown();
  // ...but the other device's save at the very same moment is what the account holds.
  accountHas(['base', 'fromThere'], T(5));
  await core.syncDown();
  eq(stored().cloud.conflict, 'diverged');
  eq(titles(stored()), 'base,fromHere', 'this device\'s plan was replaced');
});
await test('Regression: a device whose first save never arrived is asked, not left with the other device\'s plan', async () => {
  await device({ tasks: { essay: 1, lab: 1 }, editedAt: T(5), seenAt: null });
  accountHas(['history'], T(9));
  await core.syncDown();
  eq([stored().cloud.conflict, titles(stored())], ['signin', 'essay,lab']);
  eq(account.pushes, 0, 'written over the account\'s plan without asking');
});
await test('a device whose first save never arrived keeps its plan when the account\'s is empty', async () => {
  await device({ tasks: { essay: 1 }, editedAt: T(5), seenAt: null });
  accountHas([], T(9));
  await core.syncDown();
  eq([titles(account.data), stored().cloud.conflict], ['essay', false]);
});
await test('Regression: a plan saved by a newer Cadence is neither taken nor written over', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(5), seenAt: T(1) });
  accountHas(['base', 'later'], T(8));
  account.data.schema = store.STATE_SCHEMA + 1;
  await core.syncDown();
  eq([titles(stored()), account.pushes, account.at], ['base', 0, T(8)]);
  ok(/newer version of Cadence/.test(stored().cloud.error || ''), stored().cloud.error);
});
await test('Regression: an Undo still on screen goes when another device\'s plan is taken', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  ui.toast('Removed', core.undoTo(structuredClone(core.app.S)));
  ok(document.querySelector('#toast button'), 'no Undo was shown');
  accountHas(['base', 'fromPhone'], T(6));
  await core.syncDown();
  eq(titles(stored()), 'base,fromPhone');
  ok(!document.querySelector('#toast button'), 'the Undo for the plan before is still there');
});

await test('Regression: after another page signs out, this page saves nothing to the account and lets go of its session', async () => {
  await device({ tasks: { base: 1 }, editedAt: T(1), seenAt: T(1) });
  accountHas(['base', 'essay'], T(1));
  const cloud = core.app.cloud;
  // The other page signed out and wiped the plan; this page still has its copy and session.
  await store.saveState(store.normalize(null));   // what signOut({ wipe: true }) leaves
  await core.syncDown();
  eq([account.pushes, titles(account.data), cloud.forgot], [0, 'base,essay', true]);
  eq(core.app.S.account.mode, 'none', 'this page still shows the old account');
});

await test('Regression: a sign-out in another page while this page is checking the account stops this page\'s save', async () => {
  await device({ tasks: { base: 1, essay: 1 }, editedAt: T(2), seenAt: T(1) });
  accountHas(['base'], T(1));
  const cloud = core.app.cloud;
  const head = cloud.head;
  // The other page signs out while this page is asking the account where it is.
  cloud.head = async () => { await store.saveState(store.normalize(null)); return head(); };
  await core.syncDown();
  eq([account.pushes, titles(account.data), cloud.forgot], [0, 'base', true]);
  eq(titles(stored()), '', 'the account\'s plan came back into the signed-out browser');
});

log('\nSigning in by a link, and the words of an error (src/lib/cloud.js)');
await test('Regression: a sign-in link this browser did not ask for is refused', async () => {
  const real = window.fetch;
  window.fetch = async () => new Response(JSON.stringify({ id: 'someone-else', email: 'attacker@example.com' }));
  try {
    const c = cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'k', onSession: async () => {} });
    const link = { access_token: 'their-token', refresh_token: 'their-refresh', expires_in: 3600 };
    const refused = await c.adoptLink(link, { expectEmail: '' }).catch((e) => e.message);
    ok(/not asked for in this browser/.test(refused), String(refused));
    eq(c.signedIn, false, 'signed in anyway');
    ok(/not asked for/.test(await c.adoptLink(link, { expectEmail: 'kid@example.com' }).catch((e) => e.message)), 'a link for another address');
    eq((await c.adoptLink(link, { expectEmail: 'Attacker@Example.com' })).user.id, 'someone-else');
  } finally { window.fetch = real; }
});
await test('Regression: opening a sign-in link this browser did not ask for leaves it as it was', async () => {
  const real = window.fetch;
  window.fetch = async () => new Response(JSON.stringify({ id: 'someone-else', email: 'attacker@example.com' }));
  const link = { access_token: 'their-token', refresh_token: 'their-refresh', expires_in: 3600 };
  const before = { cloud: core.app.cloud, signin: core.app.signin, linkProblem: core.app.linkProblem };
  try {
    // Signed out, and no code was asked for here: refused, and still signed out.
    await store.saveState(store.normalize(null));
    core.app.S = await store.loadState();
    core.app.cloud = cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'k', onSession: async () => {} });
    await core.arriveByLink(link);
    eq(core.app.cloud.signedIn, false, 'signed in by a link nobody here asked for');
    ok(/not asked for/.test(core.app.signin?.error || ''), String(core.app.signin?.error));
    // Signed in to an account: a link for another account is refused, and the session kept.
    await device();
    core.app.cloud = cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'k', onSession: async () => {},
      session: { access_token: 'mine', refresh_token: 'mine-r', expires_at: Date.now() + 3600e3, user: { id: 'u1', email: 'kid@example.com' } } });
    await core.arriveByLink(link);
    eq(core.app.cloud.user()?.id, 'u1', 'switched to the link\'s account');
    ok(/different account/.test(core.app.linkProblem || ''), String(core.app.linkProblem));
  } finally { window.fetch = real; Object.assign(core.app, before); }
});
await test('asking for a code is noted on this device only, for the link that may follow', async () => {
  await device();
  await core.noteSignInEmail('kid@example.com');
  eq(stored().cloud.linkAsked.email, 'kid@example.com');
  eq(cloudLib.portable(stored()).cloud, undefined, 'it would go to the account');
});
await test('Regression: a database error is said in plain words, and a sentence written for the student is kept', async () => {
  const real = window.fetch;
  const c = cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'k', session: { access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 3600e3, user: { id: 'u1' } } });
  const answer = (status, body) => { window.fetch = async () => new Response(JSON.stringify(body), { status }); };
  try {
    answer(400, { code: '23514', message: 'new row for relation "clubs" violates check constraint "clubs_sizes"' });
    const big = await c.rest('clubs', { method: 'POST', body: {} }).catch((e) => e);
    eq([big.message, big.detail.includes('clubs_sizes')], ['That is larger than Cadence can save. Shorten it and try again.', true]);
    answer(400, { code: 'P0001', message: 'That invite code is invalid, already used, or more than two weeks old' });
    eq((await c.rest('rpc/accept_invite', { method: 'POST', body: {} }).catch((e) => e)).message, 'That invite code is invalid, already used, or more than two weeks old');
    answer(503, { message: 'upstream connect error, pool 7' });
    eq((await c.rest('planner_state').catch((e) => e)).message, 'Could not reach your account just now. Try again in a moment.');
  } finally { window.fetch = real; }
});

// ============================================================ the session
log('\nThe sign-in shared by several open pages (src/lib/cloud.js)');
await test('Regression: a second page renews with the session the first one saved, not the old one', async () => {
  // Supabase lets a refresh token be used once; a second use signs out every page.
  let saved = { access_token: 'at0', refresh_token: 'rt0', expires_at: Date.now() - 1000, user: { id: 'u1', email: 'kid@example.com' } };
  const used = [];
  const real = window.fetch;
  window.fetch = async (url, init = {}) => {
    if (!String(url).includes('/auth/v1/token')) return new Response('[]');
    const rt = JSON.parse(init.body).refresh_token;
    used.push(rt);
    if (rt !== 'rt0') return new Response(JSON.stringify({ error_code: 'refresh_token_already_used' }), { status: 400 });
    return new Response(JSON.stringify({ access_token: 'at1', refresh_token: 'rt1', expires_in: 3600, user: { id: 'u1', email: 'kid@example.com' } }));
  };
  try {
    const page = (name) => cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'sb_publishable_x', session: { ...saved },
      onSession: async (s) => { saved = s; }, stored: async () => saved });
    const one = page('one'), two = page('two');
    eq(await one.token(), 'at1');
    eq(await two.token(), 'at1', 'the second page');
    eq(used, ['rt0'], 'refresh tokens sent');
    ok(two.signedIn, 'the second page was signed out');
  } finally { window.fetch = real; }
});
await test('a refresh token the account no longer takes still ends the session', async () => {
  const real = window.fetch;
  window.fetch = async () => new Response(JSON.stringify({ error_code: 'refresh_token_not_found' }), { status: 400 });
  try {
    let saved = { access_token: 'at0', refresh_token: 'rt-old', expires_at: Date.now() - 1000, user: { id: 'u1' } };
    const c = cloudLib.createCloud({ url: 'https://db.example.test', anonKey: 'k', session: { ...saved }, onSession: async (s) => { saved = s; }, stored: async () => saved });
    eq(await c.token().catch((e) => e.message), 'Your session ended. Sign in again.');
    eq([c.signedIn, saved], [false, null]);
  } finally { window.fetch = real; }
});

// ============================================================ Canvas keys
log('\nA Canvas task saved under its old key (src/panel/core.js rekeyTask)');
await test('Regression: a quiz saved under its own id moves to the assignment\'s, with its time and its blocks', () => {
  const st = { tasks: { canvas_quiz_77: { id: 'canvas_quiz_77', title: 'Unit 3 quiz', status: 'todo', userEstimateMin: 40, actualMin: 15 } },
    logs: [{ taskId: 'canvas_quiz_77', actualMin: 15 }, { taskId: 'other', actualMin: 5 }],
    plan: { sessions: [{ taskId: 'canvas_quiz_77', start: 'a' }] }, dismissed: {} };
  core.rekeyTask(st, 'canvas_quiz_77', 'canvas_assignment_501');
  eq(Object.keys(st.tasks), ['canvas_assignment_501']);
  const t = st.tasks.canvas_assignment_501;
  eq([t.id, t.userEstimateMin, t.actualMin, t.title], ['canvas_assignment_501', 40, 15, 'Unit 3 quiz']);
  eq(st.logs.map((l) => l.taskId), ['canvas_assignment_501', 'other']);
  eq(st.plan.sessions.map((s) => s.taskId), ['canvas_assignment_501']);
});
await test('Regression: when both copies were saved they become one, finished if either was', () => {
  // The student finished the planner's copy; the course list's copy is untouched.
  let st = { tasks: {
    canvas_quiz_77: { id: 'canvas_quiz_77', title: 'Unit 3 quiz', status: 'done', actualMin: 30 },
    canvas_assignment_501: { id: 'canvas_assignment_501', title: 'Unit 3 quiz', status: 'todo' } },
  logs: [], plan: { sessions: [{ taskId: 'canvas_quiz_77' }, { taskId: 'canvas_assignment_501' }] }, dismissed: { canvas_quiz_77: true } };
  core.rekeyTask(st, 'canvas_quiz_77', 'canvas_assignment_501');
  eq(Object.keys(st.tasks), ['canvas_assignment_501']);
  eq([st.tasks.canvas_assignment_501.status, st.tasks.canvas_assignment_501.actualMin], ['done', 30]);
  eq(st.plan.sessions.map((s) => s.taskId), ['canvas_assignment_501', 'canvas_assignment_501']);
  eq(st.dismissed, { canvas_assignment_501: true });
  // The kept copy was finished (Canvas has the submission) and the old one has the student's estimate: finished, with the estimate.
  st = { tasks: {
    canvas_quiz_77: { id: 'canvas_quiz_77', status: 'todo', userEstimateMin: 50 },
    canvas_assignment_501: { id: 'canvas_assignment_501', status: 'done' } }, logs: [], plan: { sessions: [] } };
  core.rekeyTask(st, 'canvas_quiz_77', 'canvas_assignment_501');
  eq([st.tasks.canvas_assignment_501.status, st.tasks.canvas_assignment_501.userEstimateMin], ['done', 50]);
  // The old copy is untouched: the kept one's own data and estimate stay.
  st = { tasks: {
    canvas_quiz_77: { id: 'canvas_quiz_77', status: 'todo', aiEstimateMin: 30 },
    canvas_assignment_501: { id: 'canvas_assignment_501', status: 'todo', userEstimateMin: 25, aiEstimateMin: 45 } }, logs: [], plan: { sessions: [] } };
  core.rekeyTask(st, 'canvas_quiz_77', 'canvas_assignment_501');
  eq([Object.keys(st.tasks), st.tasks.canvas_assignment_501.userEstimateMin, st.tasks.canvas_assignment_501.aiEstimateMin], [['canvas_assignment_501'], 25, 45]);
  // Moving a task onto itself, or one that is not there, changes nothing.
  const same = structuredClone(st);
  core.rekeyTask(st, 'canvas_assignment_501', 'canvas_assignment_501');
  core.rekeyTask(st, 'missing', 'canvas_assignment_501');
  eq(st, same);
});

await test('Regression: a saved Canvas address that is not a Canvas site makes no links', async () => {
  const guide = await import('/src/panel/views/guide.js');
  await device();
  const t = { id: 'canvas_assignment_9', title: 'Lab report', source: 'canvas', courseId: '1', description: '<p>Read <a href="/courses/1/files/2">the lab slides</a> first.</p>' };
  const slides = () => guide.composeGuide(t).materials.filter((m) => /slides/i.test(m.title)).map((m) => m.url);
  core.app.S.settings.canvasHost = 'https://evil.example';
  eq(slides(), [null]);
  core.app.S.settings.canvasHost = 'https://school.instructure.com';
  eq(slides(), ['https://school.instructure.com/courses/1/files/2']);
});

await test('Regression: a push that could not take a block off Google Calendar does not say it already matches', () => {
  eq(core.pushSummary({ created: 0, updated: 0, deleted: 0, errors: ['Study old: Failed to fetch'] }), "Couldn't update Google Calendar: Study old: Failed to fetch");
  eq(core.pushSummary({ created: 0, updated: 0, deleted: 0, errors: [] }), 'Google Calendar already matches your plan');
  eq(core.pushSummary({ created: 2, updated: 1, deleted: 0, errors: [] }), 'Google Calendar updated: 2 added, 1 moved');
});

// ============================================================ Crew
log('\nCrew: ids in requests, and a club goal written by its leader (src/lib/sync.js, src/panel/views/crew.js)');
const { createSync } = await import('/src/lib/sync.js');
const crew = await import('/src/panel/views/crew.js');
const U = await import('/src/lib/util.js');
const ME = '11111111-1111-4111-8111-111111111111', CLUB = '22222222-2222-4222-8222-222222222222', OTHER = '33333333-3333-4333-8333-333333333333';
await test('Regression: an id that is not a uuid never goes into a request\'s address', async () => {
  const calls = [];
  const sync = createSync({}, { cloud: { signedIn: true, user: () => ({ id: ME }), rest: async (path, opts) => { calls.push([path, opts?.method || 'GET']); return []; } } });
  const refused = async (p) => (await p.then(() => 'sent', (e) => e.message));
  for (const p of [sync.removeMember(CLUB, `${OTHER}#`), sync.removeMember(`${CLUB}&user_id=neq.${ME}`, OTHER), sync.endPartnership('x#'),
    sync.kudos('1,2'), sync.seenNudge('abc'), sync.removeMember(CLUB, undefined)]) {
    eq(await refused(p), 'Crew sync failed: that is not a valid id.');
  }
  eq(calls, [], 'requests sent');
  await sync.removeMember(CLUB, OTHER);
  await sync.feed({ partnerIds: [OTHER, 'not-an-id', `${OTHER})`], clubIds: [CLUB, '*'] });
  eq(calls[0], [`club_members?club_id=eq.${CLUB}&user_id=eq.${OTHER}`, 'DELETE']);
  ok(calls[1][0].includes(`or=(user_id.in.(${ME},${OTHER}),club_id.in.(${CLUB}))`), calls[1][0]);
});
const HOSTILE = '<img src="/x.png" data-xss="1">';
await test('Regression: a club goal with markup or an odd number of times shows as text and a whole number', async () => {
  eq([3, 2.5, 0, 12, HOSTILE, '3', null, undefined, NaN, Infinity].map((s) => crew.weeklySessions({ sessions: s })), [3, 3, 1, 7, 1, 1, 1, 1, 1, 1]);
  eq(crew.clubEvent({ event: { label: 'Regionals', date: '2027-03-01' } }), { label: 'Regionals', date: '2027-03-01' });
  eq([{ event: { label: 'Regionals', date: 'soon' } }, { event: { label: 5, date: '2027-03-01' } }, { event: 'x' }, {}, null].map(crew.clubEvent), [null, null, null, null, null]);
  const club = { id: CLUB, name: 'Robotics', kind: 'club', role: 'member', code: 'ROBO-1', memberCount: 3, teamPct: 0.5,
    commitment: { title: 'Build nights', sessions: HOSTILE, event: { label: HOSTILE, date: U.dateKey(U.addDays(new Date(), 10)) } } };
  const before = { sync: core.app.sync, crew: core.app.crew, clubId: core.app.clubId, clubDetail: core.app.clubDetail };
  const shown = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content; };
  try {
    core.app.sync = { available: true };
    core.app.crew = { loaded: true, feed: [], partners: [], clubs: [club], nudges: [], error: null };
    let page = shown(crew.viewCrew());
    eq(page.querySelectorAll('[data-xss]').length, 0, 'markup from the club goal on the Crew tab');
    ok(page.textContent.includes('1× a week'), 'times a week on the Crew tab');
    core.app.clubId = CLUB;
    core.app.clubDetail = { [CLUB]: { ...club, members: [], posts: [] } };
    page = shown(crew.viewClub());
    eq(page.querySelectorAll('[data-xss]').length, 0, 'markup from the club goal on the club page');
    ok(page.textContent.includes('1× a week'), 'times a week on the club page');
  } finally { Object.assign(core.app, before); }
});
await test('Regression: adding a club goal of 2.5 times, or with a broken big day, to your plan keeps planning working', async () => {
  await device();
  const before = { clubId: core.app.clubId, clubDetail: core.app.clubDetail };
  try {
    core.app.clubId = CLUB;
    core.app.clubDetail = { [CLUB]: { id: CLUB, name: 'Chess', commitment: { title: { x: 1 }, sessions: 2.5, event: { label: HOSTILE, date: 'tomorrow' } }, members: [], posts: [] } };
    await crew.actions['club-adopt']();
    const c = (await store.loadState()).commitments.find((x) => x.clubId === CLUB);
    eq([c?.title, c?.target?.sessions, c?.event], ['Chess', 3, null]);
  } finally { Object.assign(core.app, before); }
});

core.app.cloud = null;
const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
