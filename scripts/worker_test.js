// Tests for the extension's background worker (src/background/service-worker.js):
// reminders, the morning note, the toolbar button, background syncing, and
// what it answers the website. It only runs inside Chrome's extension system,
// so this page gives it a stand-in for the parts of that system it uses
// (alarms, tabs, notifications, storage, messages) and drives it the way
// Chrome would: by firing the events it listens to.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ Chrome, stood in
const event = () => {
  const listeners = [];
  return { listeners, addListener: (f) => listeners.push(f), fire: (...a) => listeners.map((f) => f(...a)) };
};
const store = {};
const alarms = new Map();
const opened = [], notes = [], cleared = [], sentToTab = [], accessLevels = [];
let tabAnswers = true;
window.chrome = {
  runtime: {
    id: 'testextension', lastError: null,
    getURL: (p) => `chrome-extension://testextension/${p}`,
    getManifest: () => ({ version: '9.9.9' }),
    onInstalled: event(), onStartup: event(), onMessage: event(), onMessageExternal: event()
  },
  storage: {
    local: {
      get: async (key) => ({ [key]: store[key] === undefined ? undefined : structuredClone(store[key]) }),
      set: async (obj) => {
        for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
        chrome.storage.onChanged.fire(Object.fromEntries(Object.keys(obj).map((k) => [k, { newValue: obj[k] }])), 'local');
      },
      remove: async (key) => { delete store[key]; },
      setAccessLevel: async (o) => { accessLevels.push(o); }
    },
    onChanged: event()
  },
  alarms: {
    create: (name, info) => { alarms.set(name, { name, ...info }); },
    clear: async (name) => alarms.delete(name),
    getAll: async () => [...alarms.values()],
    onAlarm: event()
  },
  tabs: {
    create: (o) => { opened.push(o.url); },
    sendMessage: async (id, msg) => { sentToTab.push({ id, msg }); if (!tabAnswers) throw new Error('Could not establish connection.'); }
  },
  action: { onClicked: event() },
  notifications: { create: (id, o) => notes.push({ id, ...o }), clear: (id) => cleared.push(id), onButtonClicked: event(), onClicked: event() },
  identity: {
    getRedirectURL: (p) => `https://testextension.chromiumapp.org/${p}`,
    launchWebAuthFlow: (o, cb) => { chrome.runtime.lastError = { message: 'User interaction required.' }; cb(undefined); chrome.runtime.lastError = null; }
  }
};
// No request leaves this page: a background sync meets a network that is down.
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = String(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url);
  if (url.startsWith(location.origin)) return realFetch(input, init);
  throw new TypeError('Failed to fetch');
};

const worker = await import('/src/background/service-worker.js');
const { loadState, saveState } = await import('/src/lib/store.js');
const { CONFIG } = await import('/src/config.js');
const MIN = 60e3;
const fire = async (ev, ...a) => { await Promise.all(ev.fire(...a)); await sleep(30); };
const ask = (msg) => new Promise((resolve) => {
  const back = chrome.runtime.onMessage.fire(msg, {}, resolve);
  if (!back.some(Boolean)) resolve('no answer');
});
const sessionAlarms = () => [...alarms.keys()].filter((k) => k.startsWith('cadence:session:')).sort();
async function withState(edit) {
  const st = await loadState();
  edit(st);
  await saveState(st);
  await sleep(40);                    // the save fires storage.onChanged, which re-arms reminders
}
const session = (id, minutesFromNow, more = {}) => ({ id, taskId: `t_${id}`, title: `Block ${id}`, courseName: 'Biology', minutes: 45,
  start: new Date(Date.now() + minutesFromNow * MIN).toISOString(), end: new Date(Date.now() + (minutesFromNow + 45) * MIN).toISOString(), ...more });

// ------------------------------------------------------------ install
log('Installing and starting (onInstalled, onStartup)');
await test('a first install sets the daily and sync alarms and opens the welcome page', async () => {
  await fire(chrome.runtime.onInstalled, { reason: 'install' });
  const daily = alarms.get('cadence:daily');
  ok(daily, 'no daily alarm');
  eq(daily.periodInMinutes, 1440);
  ok(daily.when > Date.now() && daily.when <= Date.now() + 864e5, 'the daily alarm is not within the next day');
  eq(new Date(daily.when).getHours() * 60 + new Date(daily.when).getMinutes(), 15 * 60 + 30, 'daily time');
  eq(alarms.get('cadence:autosync')?.periodInMinutes, 20);
  eq(opened, ['chrome-extension://testextension/src/panel/panel.html?standalone=1&welcome=1']);
});
await test('Regression: when the browser starts, the daily alarm is set again if Chrome dropped it, and left alone if not', async () => {
  alarms.delete('cadence:daily');
  await fire(chrome.runtime.onStartup);
  ok(alarms.get('cadence:daily')?.periodInMinutes === 1440, 'no daily alarm after a restart');
  alarms.set('cadence:daily', { name: 'cadence:daily', periodInMinutes: 1440, when: 1234 });
  await fire(chrome.runtime.onStartup);
  eq(alarms.get('cadence:daily').when, 1234, 'a kept alarm was moved');
});
await test('Regression: the script Cadence adds to Canvas pages cannot read Cadence\'s storage', () => {
  eq(accessLevels, [{ accessLevel: 'TRUSTED_CONTEXTS' }]);
});
await test('an update opens no page', async () => {
  opened.length = 0;
  await fire(chrome.runtime.onInstalled, { reason: 'update' });
  eq(opened, []);
});
await test('background sync runs no more often than every 15 minutes, and can be turned off', async () => {
  await withState((st) => { st.autoSync.everyMinutes = 1; });
  eq(await ask({ type: 'cadence:arm-autosync' }), { ok: true });
  eq(alarms.get('cadence:autosync')?.periodInMinutes, 15);
  await withState((st) => { st.autoSync.enabled = false; });
  await ask({ type: 'cadence:arm-autosync' });
  ok(!alarms.has('cadence:autosync'), 'the sync alarm is still set');
  await withState((st) => { st.autoSync.enabled = true; st.autoSync.everyMinutes = 20; });
});

// ------------------------------------------------------------ reminders
log('\nReminders (syncReminders and the alarms)');
await test('one reminder for each coming block, five minutes before it starts', async () => {
  alarms.set('cadence:session:stale', { name: 'cadence:session:stale', when: Date.now() + 1e6 });
  await withState((st) => {
    st.settings.remindersEnabled = true;
    st.settings.remindLeadMin = 5;
    st.plan = { sessions: [session('a', 60), session('b', 120, { done: true }), session('c', -30), session('d', 3)] };
  });
  eq(sessionAlarms(), ['cadence:session:a']);
  const st = await loadState();
  eq(alarms.get('cadence:session:a').when, +new Date(st.plan.sessions[0].start) - 5 * MIN);
  ok(alarms.has('cadence:daily'), 'other alarms were cleared too');
});
await test('at most 20 reminders, the soonest first (Chrome limits alarms)', async () => {
  await withState((st) => { st.plan = { sessions: Array.from({ length: 30 }, (_, i) => session(`n${String(i).padStart(2, '0')}`, 300 - i * 5)) }; });
  const set = sessionAlarms();
  eq(set.length, 20);
  ok(!set.includes('cadence:session:n00') && set.includes('cadence:session:n29'), 'kept the latest instead of the soonest');
});
await test('no reminders when they are turned off', async () => {
  await withState((st) => { st.settings.remindersEnabled = false; st.plan = { sessions: [session('a', 60)] }; });
  eq(sessionAlarms(), []);
  await withState((st) => { st.settings.remindersEnabled = true; });
  eq(sessionAlarms(), ['cadence:session:a']);
});
await test('a reminder says what to start, for how long, and which part', async () => {
  notes.length = 0;
  await withState((st) => { st.plan = { sessions: [session('p', 60, { part: 2, parts: 3 }), session('q', 90, { done: true })] }; });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:session:p' });
  eq(notes.map((n) => [n.id, n.title, n.message]), [['cadence:session:p', 'Time to start: Block p', 'Biology · 45 min · part 2 of 3']]);
  eq(notes[0].buttons.map((b) => b.title), ['Started', 'Snooze 15m']);
});
await test('no reminder for a block already done, or one no longer planned', async () => {
  notes.length = 0;
  await fire(chrome.alarms.onAlarm, { name: 'cadence:session:q' });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:session:gone' });
  await fire(chrome.alarms.onAlarm, { name: 'something-else' });
  eq(notes, []);
});
await test('"Snooze 15m" sets the reminder again in 15 minutes', async () => {
  const before = Date.now();
  await fire(chrome.notifications.onButtonClicked, 'cadence:session:p', 1);
  const a = alarms.get('cadence:snooze:p');
  ok(a && a.when >= before + 15 * MIN && a.when <= Date.now() + 15 * MIN, 'snooze time');
  ok(cleared.includes('cadence:session:p'), 'the notification stayed up');
});
await test('Regression: a snoozed reminder outlasts the next save of the plan, and comes back with its buttons', async () => {
  await withState((st) => { st.settings.remindLeadMin = 5; });   // any save re-arms the plan's reminders
  ok(alarms.has('cadence:snooze:p'), 'the snooze was cleared by the save');
  notes.length = 0;
  await fire(chrome.alarms.onAlarm, { name: 'cadence:snooze:p' });
  eq(notes.map((n) => [n.id, n.title]), [['cadence:session:p', 'Time to start: Block p']]);
  eq(notes[0].buttons.map((b) => b.title), ['Started', 'Snooze 15m']);
});
await test('"Started" marks the block started and its assignment in progress', async () => {
  await withState((st) => { st.tasks = { t_p: { id: 't_p', title: 'Lab', status: 'todo' } }; });
  await fire(chrome.notifications.onButtonClicked, 'cadence:session:p', 0);
  const st = await loadState();
  ok(st.plan.sessions.find((s) => s.id === 'p').startedAt, 'not started');
  eq(st.tasks.t_p.status, 'in_progress');
  // A snooze still waiting says nothing about a block already started.
  notes.length = 0;
  await fire(chrome.alarms.onAlarm, { name: 'cadence:snooze:p' });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:session:p' });
  eq(notes, []);
});
await test('clicking a notification opens Cadence', async () => {
  opened.length = 0;
  await fire(chrome.notifications.onClicked, 'cadence:today');
  eq(opened, ['chrome-extension://testextension/src/panel/panel.html?standalone=1']);
});

// ------------------------------------------------------------ the morning note
log('\nThe daily note');
await test('says how much work is planned today', async () => {
  notes.length = 0;
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  const at = (h) => new Date(+noon + h * 3600e3).toISOString();
  await withState((st) => { st.plan = { sessions: [{ id: 'x', minutes: 45, start: at(0) }, { id: 'y', minutes: 45, start: at(1) }, { id: 'z', minutes: 30, start: at(2), done: true }, { id: 'w', minutes: 60, start: at(30) }] }; });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:daily' });
  await sleep(50);
  eq(notes.map((n) => n.message), ['1h 30m of work, broken into blocks. Open Cadence to see the order.']);
});
await test('says nothing on a day with no work', async () => {
  notes.length = 0;
  await withState((st) => { st.plan = { sessions: [] }; });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:daily' });
  await sleep(50);
  eq(notes, []);
});

// ------------------------------------------------------------ the toolbar
log('\nThe toolbar button');
await test('on a Canvas page it opens the panel there', async () => {
  opened.length = 0; sentToTab.length = 0; tabAnswers = true;
  await fire(chrome.action.onClicked, { id: 7, url: 'https://nueva.instructure.com/courses/1' });
  eq(sentToTab, [{ id: 7, msg: { type: 'cadence:open' } }]);
  eq(opened, []);
});
await test('on a Canvas page where Cadence has not loaded, it opens its own tab', async () => {
  opened.length = 0; tabAnswers = false;
  await fire(chrome.action.onClicked, { id: 7, url: 'https://school.canvaslms.com/' });
  eq(opened, ['chrome-extension://testextension/src/panel/panel.html?standalone=1']);
  tabAnswers = true;
});
await test('Regression: a page that only mentions instructure.com in its address is not Canvas', async () => {
  opened.length = 0; sentToTab.length = 0;
  for (const url of ['https://evil.example/?next=instructure.com', 'https://instructure.com.evil.example/', 'https://notinstructure.com/']) {
    await fire(chrome.action.onClicked, { id: 9, url });
  }
  eq(sentToTab, []);
  eq(opened.length, 3);
  ok(worker.isCanvasPage('https://instructure.com/') && worker.isCanvasPage('https://a.b.instructure.com/x'), 'real Canvas');
  ok(!worker.isCanvasPage('') && !worker.isCanvasPage('not a url') && !worker.isCanvasPage(null), 'nothing is Canvas');
  // Cadence runs on Canvas over https only (manifest.json): a plain http page has no button to open.
  ok(!worker.isCanvasPage('http://school.instructure.com/courses/1'), 'http Canvas');
});

// ------------------------------------------------------------ the website
log('\nAnswering the website (onMessageExternal)');
const external = (msg, sender) => new Promise((resolve) => {
  const back = chrome.runtime.onMessageExternal.fire(msg, sender, resolve);
  if (!back.some(Boolean)) resolve('no answer');
});
const SITE = `https://${CONFIG.site.domain}`;
await test('answers Cadence\'s own website', async () => {
  const r = await external({ type: 'cadence:mail-ping' }, { origin: SITE });
  eq([r.ok, r.version], [true, '9.9.9']);
});
for (const [what, msg, sender] of [
  ['another website', { type: 'cadence:mail-ping' }, { origin: 'https://evil.example' }],
  ['a look-alike address', { type: 'cadence:mail-ping' }, { origin: `${SITE}.evil.example` }],
  ['plain http', { type: 'cadence:mail-ping' }, { origin: SITE.replace('https', 'http') }],
  ['no origin', { type: 'cadence:mail-ping' }, {}],
  ['a message type it does not have', { type: 'cadence:read-everything' }, { origin: SITE }],
  ['an extra field', { type: 'cadence:mail-ping', and: 'more' }, { origin: SITE }],
  ['not an object', 'cadence:mail-ping', { origin: SITE }]
]) await test(`gives no answer at all to ${what}`, async () => eq(await external(msg, sender), 'no answer'));

// ------------------------------------------------------------ background sync
log('\nBackground sync');
await test('does nothing before setup is finished', async () => {
  await withState((st) => { st.profile.onboarded = false; st.autoSync.lastRun = null; st.sources = { canvasFeed: { enabled: true, url: 'https://x.instructure.com/feeds/calendars/user_a.ics' } }; });
  await fire(chrome.alarms.onAlarm, { name: 'cadence:autosync' });
  eq((await loadState()).autoSync.lastRun, null);
});
await test('does nothing with no calendars connected', async () => {
  await withState((st) => { st.profile.onboarded = true; st.sources = {}; });
  eq(await ask({ type: 'cadence:autosync' }), { ok: true });
  eq((await loadState()).autoSync.lastRun, null);
});
await test('with the network down, it finishes and records what happened', async () => {
  await withState((st) => { st.profile.onboarded = true; st.sources = { canvasFeed: { enabled: true, url: 'https://x.instructure.com/feeds/calendars/user_a.ics' } }; });
  eq(await ask({ type: 'cadence:autosync' }), { ok: true });
  const st = await loadState();
  ok(st.autoSync.lastRun || st.autoSync.lastError, 'nothing recorded');
});
await test('unknown messages get no answer', async () => eq(await ask({ type: 'cadence:format-disk' }), 'no answer'));

// ------------------------------------------------------------ Google Calendar
log('\nAdding blocks to Google Calendar (background sync)');
const G = await import('/src/lib/sources/googleCalendar.js');
// A stand-in Google Calendar holding one event Cadence added for a block the
// plan no longer has, so a sync has one to take off. `failDelete` makes each
// delete fail as a dropped connection does.
function staleBlockOnGoogle({ failDelete = false } = {}) {
  const start = new Date(Date.now() + 26 * 60 * MIN);
  const ev = G.toGoogleEvent({ key: 'old|x', itemId: 'old', title: 'Study old', start, end: new Date(+start + 45 * MIN) });
  const events = new Map([['ev1', { ...ev, id: 'ev1', status: 'confirmed' }]]);
  const writes = [];
  const before = window.fetch;
  window.fetch = async (input, init = {}) => {
    const url = new URL(String(input instanceof URL ? input.href : input));
    if (url.host !== 'www.googleapis.com') return before(input, init);
    const method = init.method || 'GET';
    if (method === 'GET') return new Response(JSON.stringify({ items: [...events.values()] }), { status: 200 });
    writes.push(method);
    if (method !== 'DELETE') return new Response('{}', { status: 400 });
    if (failDelete) throw new TypeError('Failed to fetch');
    events.delete(decodeURIComponent(url.pathname.split('/events/')[1]));
    return new Response(null, { status: 204 });
  };
  return { events, writes, undo: () => { window.fetch = before; } };
}
// Adding blocks turned on, nothing opted in, and a sign-in held in memory as the worker holds one.
async function addingBlocksOn() {
  await withState((st) => {
    st.profile.onboarded = true;
    st.tasks = {};
    st.plan = { sessions: [] };
    st.sources = { google: { enabled: true, push: true, pushCalendarId: 'primary', selected: ['primary'], pushError: null,
      calendars: [{ id: 'primary', name: 'Calendar', primary: true, selected: true, canWrite: true }] } };
  });
  G.hold({ accessToken: 'tok', expiresAt: Date.now() + 60 * MIN, scopes: [G.SCOPES.read, G.SCOPES.write] });
}
await test('Regression: the background sync waits while a Cadence page is writing to Google Calendar', async () => {
  await addingBlocksOn();
  const google = staleBlockOnGoogle();
  let release = () => {};
  await new Promise((taken) => navigator.locks.request('cadence-google-push', () => { taken(); return new Promise((r) => { release = r; }); }));
  try {
    const sync = ask({ type: 'cadence:autosync' });
    // Until the sync is waiting its turn, or has written to Google without waiting.
    const waiting = async () => (await navigator.locks.query()).pending.some((l) => l.name === 'cadence-google-push');
    for (let i = 0; i < 100 && !google.writes.length && !(await waiting()); i++) await sleep(20);
    eq(google.writes, [], 'written to Google while a page was writing to it');
    release();
    eq(await sync, { ok: true });
    eq([google.writes, google.events.size], [['DELETE'], 0]);
    const st = await loadState();
    ok(st.sources.google.lastPush && st.sources.google.pushError === null, `lastPush ${st.sources.google.lastPush}, pushError ${st.sources.google.pushError}`);
  } finally { release(); google.undo(); }
});
await test('Regression: a background sync that could not take a block off Google Calendar says so', async () => {
  await addingBlocksOn();
  const google = staleBlockOnGoogle({ failDelete: true });
  try {
    eq(await ask({ type: 'cadence:autosync' }), { ok: true });
    eq([google.writes, google.events.size], [['DELETE'], 1]);
    eq((await loadState()).sources.google.pushError, 'Study old: Failed to fetch');
  } finally { google.undo(); G.drop(); }
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
