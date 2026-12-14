// Tests for accounts: guests, becoming an account, signing in with a plan
// already in this browser, signing out, and deleting (src/panel/core.js,
// src/lib/cloud.js, src/lib/merge.js).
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

// ======================================================== putting two plans together
log('Putting two plans together (src/lib/merge.js)');
const { mergePlans, addedWords } = await import('/src/lib/merge.js');
const task = (id, title, o = {}) => ({ id, title, status: 'todo', source: 'manual', due: null, courseName: '', ...o });
const act = (id, title, o = {}) => ({ id, title, kind: 'club', schedule: { mode: 'fixed', days: [1, 3], start: '15:45', end: '17:30' }, archived: false, ...o });
const byId = (xs) => Object.fromEntries(xs.map((x) => [x.id, x]));
const ids = (o) => Object.keys(o).sort();

await test('what only this browser has is added, and the account\'s plan wins where they differ', () => {
  const account = { tasks: byId([task('a', 'Essay')]), commitments: [act('c1', 'Robotics')], settings: { sessionMaxMin: 25 }, school: { start: '08:00', off: { '2027-01-04': true } } };
  const device = { tasks: byId([task('b', 'Lab report')]), commitments: [act('c2', 'Debate')], settings: { sessionMaxMin: 75 }, school: { start: '09:00', off: { '2027-01-05': true } } };
  const { plan, added } = mergePlans(account, device);
  eq([ids(plan.tasks), plan.commitments.map((c) => c.id)], [['a', 'b'], ['c1', 'c2']]);
  eq([plan.settings.sessionMaxMin, plan.school.start, ids(plan.school.off)], [25, '08:00', ['2027-01-04', '2027-01-05']]);
  eq(added, { assignments: 1, activities: 1, events: 0, checkins: 0 });
});
await test('the same Canvas assignment on both is one assignment, finished if either is', () => {
  const c = (o) => task('canvas_assignment_42', 'Problem set 4', { source: 'canvas', due: '2027-01-08T07:59:00.000Z', ...o });
  const { plan, added } = mergePlans({ tasks: byId([c({ userEstimateMin: 40 })]) }, { tasks: byId([c({ source: 'canvas-feed', status: 'done', completedAt: 'X', userEstimateMin: 90 })]) });
  eq([ids(plan.tasks), plan.tasks.canvas_assignment_42.status, plan.tasks.canvas_assignment_42.userEstimateMin, added.assignments], [['canvas_assignment_42'], 'done', 40, 0]);
});
await test('the same assignment typed in twice is joined, and what was logged on it follows', () => {
  const account = { tasks: byId([task('x1', 'Spanish quiz', { due: '2027-01-08T07:59:00Z', courseName: 'Spanish 3' })]), logs: [] };
  const device = { tasks: byId([task('y1', ' spanish  QUIZ ', { due: '2027-01-08T07:59:00.000Z', courseName: 'spanish 3', userEstimateMin: 30 })]), logs: [{ taskId: 'y1', at: 'T', actualMin: 25 }], dismissed: { y1: true } };
  const got = mergePlans(account, device);
  eq([ids(got.plan.tasks), got.plan.tasks.x1.userEstimateMin, got.plan.logs[0].taskId, got.plan.dismissed, got.ids.get('y1')], [['x1'], 30, 'x1', { x1: true }, 'x1']);
});
await test('two assignments that only look alike are both kept', () => {
  const twice = [task('p', 'Reading log', { due: '2027-01-08T07:59:00Z' }), task('q', 'Reading log', { due: '2027-01-08T07:59:00Z' })];
  const { plan } = mergePlans({ tasks: byId([task('a', 'Reading log', { due: '2027-01-08T07:59:00Z' })]) }, { tasks: byId(twice) });
  eq(Object.keys(plan.tasks).length, 2, 'one joined, one kept');
  eq(ids(mergePlans({ tasks: byId([task('a', 'Essay', { due: '2027-01-08T07:59:00Z' })]) }, { tasks: byId([task('b', 'Essay', { due: '2027-01-15T07:59:00Z' })]) }).plan.tasks), ['a', 'b'], 'a different day');
});
await test('an activity on both is one activity, and check-ins made here move to it', () => {
  const account = { commitments: [act('c1', 'Robotics')], checkins: [{ id: 'k1', commitmentId: 'c1', date: '2026-12-09', at: '2026-12-09T23:30:00Z', minutes: 105 }] };
  const device = { commitments: [act('d1', 'robotics', { schedule: { mode: 'fixed', days: [3, 1], start: '15:45', end: '17:30' }, why: 'Regionals' })],
    checkins: [{ id: 'k2', commitmentId: 'd1', date: '2026-12-09', at: '2026-12-09T23:31:00Z', minutes: 100 }, { id: 'k3', commitmentId: 'd1', date: '2026-12-07', at: '2026-12-07T23:30:00Z', minutes: 105 }] };
  const { plan, added } = mergePlans(account, device);
  eq([plan.commitments.length, plan.commitments[0].id, plan.commitments[0].why], [1, 'c1', 'Regionals']);
  eq(plan.checkins.map((k) => [k.id, k.commitmentId]), [['k1', 'c1'], ['k3', 'c1']], 'the same session twice is one check-in');
  eq([added.activities, added.checkins], [0, 1]);
});
await test('the same activity at other times is kept as its own', () => {
  eq(mergePlans({ commitments: [act('c1', 'Robotics')] }, { commitments: [act('d1', 'Robotics', { schedule: { mode: 'flexible' } })] }).plan.commitments.length, 2);
  eq(mergePlans({ commitments: [act('c1', 'Robotics', { archived: true })] }, { commitments: [act('d1', 'Robotics')] }).plan.commitments.length, 2, 'one put away does not swallow a live one');
});
await test('events are not doubled, and repeating rules of one imported file stay one', () => {
  const ev = (id, o = {}) => ({ id, title: 'Dentist', source: 'manual', start: '2027-01-08T23:00:00.000Z', end: '2027-01-09T00:00:00.000Z', ...o });
  const rule = { uid: 'u1', title: 'Tutoring', start: [2027, 1, 4, 16, 0] };
  const { plan, added } = mergePlans({ busy: [ev('1')], icsSeries: [rule] }, { busy: [ev('2'), ev('3', { start: '2027-01-09T23:00:00Z', end: '2027-01-10T00:00:00Z' })], icsSeries: [rule] });
  eq([plan.busy.map((b) => b.id), added.events, plan.icsSeries.length], [['1', '3'], 1, 1]);
});
await test('Regression: merging again adds nothing, so an interrupted merge can be run again', () => {
  const account = { tasks: byId([task('a', 'Essay', { due: '2027-01-08T07:59:00Z' })]), commitments: [act('c1', 'Robotics')], checkins: [], busy: [], logs: [], activeDays: ['2026-12-01'], memory: { notes: [{ id: 'n', text: 'Chem is hard', at: '1' }] } };
  const device = { tasks: byId([task('b', 'Essay', { due: '2027-01-08T07:59:00Z' }), task('c', 'Essay', { due: '2027-01-08T07:59:00Z' }), task('d', 'Lab')]), commitments: [act('d1', 'Robotics'), act('d2', 'Debate')],
    checkins: [{ id: 'k', commitmentId: 'd1', date: '2026-12-09', at: '2026-12-09T23:30:00Z', minutes: 60 }], busy: [{ id: 'e', title: 'Trip', start: '2027-01-08T23:00:00Z', end: '2027-01-09T00:00:00Z' }],
    logs: [{ taskId: 'b', at: 'T', actualMin: 5 }], activeDays: ['2026-12-02'], memory: { notes: [{ id: 'm', text: 'chem is hard.', at: '2' }, { id: 'o', text: 'Late on Tuesdays', at: '3' }] } };
  const once = mergePlans(account, device).plan;
  const twice = mergePlans(once, device);
  eq(twice.plan, once);
  eq(twice.added, { assignments: 0, activities: 0, events: 0, checkins: 0 });
  eq([once.memory.notes.length, once.activeDays], [2, ['2026-12-01', '2026-12-02']]);
});
await test('neither plan given is changed, and odd or missing sections do not stop it', () => {
  const account = { tasks: byId([task('a', 'Essay')]) }, device = { tasks: byId([task('b', 'Lab')]), commitments: null, checkins: 'x', busy: [null], memory: null, streak: null, profile: { name: 'Sam', onboarded: true, consentedAt: '2026-12-01' } };
  const before = JSON.stringify([account, device]);
  const { plan } = mergePlans(account, device);
  eq(JSON.stringify([account, device]), before);
  eq([plan.profile.name, plan.profile.onboarded, plan.commitments, plan.busy], ['Sam', true, [], []]);
  eq(ids(mergePlans(null, undefined).plan.tasks), []);
});
await test('what was brought along is said in words', () => {
  eq([addedWords({ assignments: 3, activities: 1 }), addedWords({ events: 1 }), addedWords({ assignments: 1, activities: 2, events: 2 }), addedWords()], ['3 assignments and 1 activity', '1 event', '1 assignment, 2 activities and 2 events', '']);
});

// ======================================================== guests, accounts, leaving
log('\nGuests, accounts and leaving (src/panel/core.js, src/lib/cloud.js)');
const { CONFIG } = await import('/src/config.js');
const store = await import('/src/lib/store.js');
const cloudLib = await import('/src/lib/cloud.js');
const { fakeSupabase, CODE } = await import('/scripts/fake_supabase.js');
const fake = fakeSupabase(CONFIG.supabaseUrl.replace(/\/+$/, ''));
const core = await import('/src/panel/core.js');
const { asides } = await import('/src/lib/aside.js');
const KEY = 'cadence.state.v1';
const stored = () => JSON.parse(localStorage.getItem(KEY) || 'null');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, what, ms = 4000) => { const end = Date.now() + ms; for (;;) { if (await check()) return; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await wait(25); } };
const settled = () => core.syncDown();
const plan = (tasks = [], o = {}) => ({ ...structuredClone(store.DEFAULT_STATE), tasks: Object.fromEntries(tasks.map((t) => [t.id, t])), profile: { name: 'Sam', onboarded: true, consentedAt: '2026-12-01T00:00:00.000Z', policySeen: '2026-12-12' }, ...o });
/** A browser with nothing in it, connected to the stand-in. */
async function fresh() {
  fake.reset();
  for (const k of [KEY, 'cadence.aside.v1', 'cadence.consented-at']) localStorage.removeItem(k);
  core.app.S = await store.loadState();
  Object.assign(core.app, { entry: null, signin: null, deleting: null });
  core.app.cloud = cloudLib.createCloud({ url: CONFIG.supabaseUrl, anonKey: CONFIG.supabaseKey,
    onSession: (session) => core.persist((st) => { st.cloud.session = session; }, { recalc: false, edit: false }),
    stored: async () => (await store.loadState()).cloud?.session || null });
  core.rebuildSync();
}
/** A guest whose week is saved, with these assignments. */
async function guest(tasks = []) {
  await fresh();
  await core.startGuest();
  await until(() => stored()?.account?.id, 'the guest account');
  if (tasks.length) await core.persist((st) => { for (const t of tasks) st.tasks[t.id] = t; st.profile.onboarded = true; });
  await settled();
  return stored().account.id;
}
const hw = (id, title, o = {}) => ({ id, title, status: 'todo', source: 'manual', due: '2027-01-08T07:59:00.000Z', courseName: '', ...o });

await test('Continue as Guest makes one guest account, even with two tabs starting at once, and saves the week to it', async () => {
  await fresh();
  await core.startGuest();
  await Promise.all([settled(), settled(), settled()]);
  eq([fake.count('POST auth/signup'), stored().account.mode], [1, 'guest']);
  const id = stored().account.id;
  await core.persist((st) => { st.tasks.a = hw('a', 'Essay'); });
  await settled();
  eq(Object.keys(fake.db.plans.get(id).data.tasks), ['a'], 'the week in the guest account');
  ok(fake.db.users.get(id).anonymous, 'not anonymous');
});
await test('Regression: with no connection a guest still starts, and is told the week is safe here', async () => {
  await fresh();
  fake.fail('auth/signup', { offline: true });
  await core.startGuest();
  await settled();
  eq([stored().account.mode, stored().account.id], ['guest', null]);
  ok(/safe in this browser/.test(stored().cloud.error || ''), String(stored().cloud.error));
  await core.persist((st) => { st.tasks.a = hw('a', 'Essay'); });
  await settled();
  eq(fake.count('POST auth/signup'), 1, 'asked again straight away');
  eq(Object.keys(stored().tasks), ['a'], 'the week was lost');
});
await test('a guest who makes an account keeps the same account and row: nothing is copied or doubled', async () => {
  const id = await guest([hw('a', 'Essay')]);
  eq(await core.sendRegistrationCode('kid@example.test'), 'guest');
  const r = await core.confirmRegistration('kid@example.test', CODE, { kind: 'guest', password: 'long enough' });
  ok(r.done && r.became, JSON.stringify(r));
  eq([stored().account.mode, stored().account.id, stored().account.email], ['cloud', id, 'kid@example.test']);
  const u = fake.db.users.get(id);
  eq([u.anonymous, u.email, u.password, fake.db.plans.size, fake.db.registered.get(id)?.from_guest], [false, 'kid@example.test', 'long enough', 1, true]);
});
await test('Regression: the code worked but its answer was lost: the guest still becomes the account', async () => {
  const id = await guest([hw('a', 'Essay')]);
  await core.sendRegistrationCode('kid@example.test');
  fake.fail('auth/verify', { lost: true });
  await core.confirmRegistration('kid@example.test', CODE, { kind: 'guest', password: 'long enough' });
  eq([stored().account.mode, stored().account.id], ['cloud', id]);
});
await test('an email that already has an account: proving it asks which week to keep, changing nothing first, and Keep both joins them once', async () => {
  const canvas = hw('canvas_assignment_7', 'Lab', { source: 'canvas' });
  const guestId = await guest([hw('b', 'Spanish quiz'), canvas]);
  const owner = fake.account({ email: 'kid@example.test', data: plan([hw('x', 'History reading'), canvas]) });
  eq(await core.sendRegistrationCode('kid@example.test'), 'new', 'the reply says whether the address has an account');
  const r = await core.confirmRegistration('kid@example.test', CODE, { kind: 'new' });
  ok(r.conflict, JSON.stringify(r));
  eq([stored().account.mode, stored().account.id], ['guest', guestId], 'this browser changed before the answer');
  const added = await core.chooseEntry('both');
  eq(Object.keys(fake.db.plans.get(owner.id).data.tasks).sort(), ['b', 'canvas_assignment_7', 'x']);
  eq([stored().account.id, added.assignments], [owner.id, 1]);
  await until(() => !fake.db.users.has(guestId), 'the guest left behind deleted');
});
await test('Regression: if the account\'s week cannot be read, the sign-in is undone and the guest is as it was', async () => {
  const guestId = await guest([hw('b', 'Quiz')]);
  const owner = fake.account({ email: 'kid@example.test', data: plan([hw('x', 'Reading')]) });
  fake.fail('planner_state?select=data', { offline: true, always: true });
  let said = '';
  try { await core.signInPassword('kid@example.test', 'correct horse'); } catch (e) { said = e.message; }
  fake.calm();
  ok(/nothing was changed/.test(said), said);
  eq([stored().account.mode, stored().account.id, core.app.cloud.user().id], ['guest', guestId, guestId]);
  void owner;
});
await test('choosing the account\'s week sets this browser\'s aside, and it can be added back later', async () => {
  await guest([hw('b', 'Quiz')]);
  fake.account({ email: 'kid@example.test', data: plan([hw('x', 'Reading')]) });
  ok((await core.signInPassword('kid@example.test', 'correct horse')).conflict);
  await core.chooseEntry('account');
  eq(Object.keys(stored().tasks), ['x']);
  const kept = (await asides()).filter((w) => w.why === 'choice');
  eq(kept.length, 1, 'set aside');
  await core.bringBackAside(kept[0].id);
  eq(Object.keys(stored().tasks).sort(), ['b', 'x']);
});
await test('signing out as a guest deletes nothing anywhere, and the start screen can open the week again', async () => {
  const id = await guest([hw('a', 'Essay')]);
  await core.signOut();
  eq(stored().account.mode, 'none');
  ok(fake.db.plans.has(id) && fake.db.users.has(id), 'deleted from the database');
  const w = (await asides()).find((x) => x.why === 'signout');
  ok(w, 'not set aside');
  await core.resumeAside(w.id);
  eq([stored().account.mode, stored().account.id, Object.keys(stored().tasks)], ['guest', id, ['a']]);
  ok(core.app.cloud.signedIn, 'the guest session did not come back');
});
await test('Regression: deleting needs the word and a recent sign-in, and nothing is deleted until both are there', async () => {
  await fresh();
  fake.account({ email: 'kid@example.test', data: plan([hw('x', 'Reading')]) });
  await core.signInPassword('kid@example.test', 'correct horse');
  const id = stored().account.id;
  let e1 = null, e2 = null;
  try { await core.deleteAccount('delete'); } catch (e) { e1 = e; }
  fake.db.minutes = 30;
  try { await core.deleteAccount('DELETE'); } catch (e) { e2 = e; }
  ok(e1 && e2?.again, `${e1?.message} / ${e2?.message}`);
  ok(fake.db.users.has(id), 'deleted');
  await core.proveWithPassword('correct horse');
  await core.deleteAccount('DELETE');
  ok(!fake.db.users.has(id) && !fake.db.plans.has(id), 'still there');
  eq([stored().account.mode, core.app.signin?.step], ['none', 'deleted']);
});
await test('Regression: a deletion whose answer was lost is confirmed by asking the account service, not repeated blindly', async () => {
  await fresh();
  fake.account({ email: 'kid@example.test' });
  await core.signInPassword('kid@example.test', 'correct horse');
  fake.fail('rpc/delete_my_account', { lost: true });
  await core.deleteAccount('DELETE');
  eq([fake.db.users.size, stored().account.mode, fake.count('rpc/delete_my_account')], [0, 'none', 1]);
});
await test('Regression: a school web filter answering a renewal with its own page does not sign anyone out', async () => {
  await fresh();
  fake.account({ email: 'kid@example.test' });
  await core.signInPassword('kid@example.test', 'correct horse');
  fake.fail('auth/token', { html: 403 });
  let said = '';
  try { await core.app.cloud.renew(); } catch (e) { said = e.message; }
  ok(/Could not reach/.test(said), said);
  ok(core.app.cloud.signedIn && stored().cloud.session, 'signed out by a page that was not Supabase');
});
await test('Google: a first sign-in from Sign In asks the 13-or-older step first, Cancel removes the account it made, and Create Account does not ask again', async () => {
  await fresh();
  CONFIG.googleSignIn = true;
  window.chrome = { runtime: {}, identity: { getRedirectURL: (p) => `https://ext.chromiumapp.org/${p}`, launchWebAuthFlow: ({ url }, cb) => { fake.google(url, { email: 'new@example.test' }).then(cb); } } };
  try {
    const r = await core.googleGo('signin');
    ok(r.finish, JSON.stringify(r));
    eq(stored()?.account?.mode || 'none', 'none', 'signed in before the step');
    const made = fake.byEmail('new@example.test');
    await core.cancelRegistration();
    ok(!fake.db.users.has(made.id), 'the account Google made is still there');
    const r2 = await core.googleGo('create', { consented: true });
    ok(r2.done, JSON.stringify(r2));
    eq([stored().account.mode, fake.db.registered.has(stored().account.id)], ['cloud', true]);
  } finally { delete window.chrome; CONFIG.googleSignIn = false; }
});
await test('Google: a guest who adds Google keeps the same account, and a Google account taken elsewhere is refused with nothing changed', async () => {
  const id = await guest([hw('a', 'Essay')]);
  const other = fake.account({ email: 'taken@example.test', google: 'g_taken', providers: ['google'] });
  CONFIG.googleSignIn = true;
  let as = 'taken@example.test', sub = 'g_taken';
  window.chrome = { runtime: {}, identity: { getRedirectURL: (p) => `https://ext.chromiumapp.org/${p}`, launchWebAuthFlow: ({ url }, cb) => { fake.google(url, { email: as, sub }).then(cb); } } };
  try {
    let said = '';
    try { await core.googleGo('link'); } catch (e) { said = e.message; }
    ok(/already has its own Cadence account/.test(said), said);
    eq([stored().account.mode, stored().account.id], ['guest', id]);
    as = 'kid@example.test'; sub = 'g_kid';
    const r = await core.googleGo('link');
    ok(r.became, JSON.stringify(r));
    eq([stored().account.mode, stored().account.id, stored().account.email], ['cloud', id, 'kid@example.test']);
    void other;
  } finally { delete window.chrome; CONFIG.googleSignIn = false; }
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed${failed.length ? `; ${failed.length} failed` : ''}.`);
document.title = failed.length ? `FAIL ${failed.length}` : `PASS ${results.length}`;
window.__results = results;
