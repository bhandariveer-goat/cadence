// Unit tests for the screen modules (src/panel). Each is imported on its own,
// given a fixed plan in app.S, and asked to draw; where it has buttons that
// decide something (deleting, saving, the tour), they are pressed. The whole
// app clicked through is flows_test.js and e2e_test.js; this page checks each
// module by itself.
//
// The plan is kept in memory. The few things that write to the browser's
// storage are put back at the end.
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
const EVIL = '<img id="evil" src="x">';

const kept = new Map(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
window.fetch = async () => new Response('{}', { status: 503 });      // no screen may reach a server here

const core = await import('/src/panel/core.js');
const { app } = core;
const { DEFAULT_STATE, saveState } = await import('/src/lib/store.js');
const Mock = await import('/src/panel/mock.js');
const Shell = await import('/src/panel/shell.js');
Shell.mountShell(document.getElementById('root'));
const $ = (s) => document.querySelector(s);
/** A screen's markup as elements, without putting it on the page. */
const dom = (html) => new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body;
const noEvil = (html, where) => ok(!dom(html).querySelector('#evil'), `${where} drew a name as markup`);

/** A fresh week for a signed-in-on-this-browser student. */
function fresh({ empty = false, mode = 'local' } = {}) {
  const st = structuredClone(DEFAULT_STATE);
  st.account = { mode, id: null, email: mode === 'cloud' ? 'sam@school.org' : '', name: 'Sam', createdAt: new Date().toISOString() };
  st.profile = { ...st.profile, name: 'Sam', onboarded: true, consentedAt: new Date().toISOString() };
  st.tourSeen = true;
  if (!empty) {
    st.tasks = Object.fromEntries(Mock.mockTasks().map((t) => [t.id, t]));
    st.commitments = Mock.mockCommitments();
    st.checkins = Mock.mockCheckins();
    st.busy = Mock.mockEvents();
    st.logs = Mock.mockLogs;
  }
  core.recompute(st);
  app.S = st;
  app.ob = app.deleting = app.signin = app.agent = app.openTask = app.entry = null;
  app.view = 'today'; app.stack = []; app.weekOffset = 0; app.planDay = null; app.calMode = null;
  app.courses = Mock.mockCourses;
  app.cloud = null;
  app.crew = { feed: [], partners: [], clubs: [], nudges: [], loaded: true, loading: false, error: null };
  return st;
}

// ================================================================ the frame
log('The frame, theme and sample data (shell.js, theme.js, mock.js)');
await test('the shell lays down each region once', () => {
  for (const id of ['top', 'view', 'tabs', 'side', 'agent', 'save-prompt', 'toast', 'sheet', 'sheet-form']) eq(document.querySelectorAll(`#${id}`).length, 1, id);
  ok(['⌘', 'Ctrl+'].includes(Shell.MOD));
  ok(Shell.MARK.startsWith('<svg'));
});
await test('the theme is light until chosen, a choice is kept, and anything else is ignored', () => {
  const T = window.CadenceTheme;
  localStorage.removeItem('cadence.theme');
  eq(T.preference(), 'light');
  let said = null;
  document.addEventListener('cadence:theme', (e) => { said = e.detail; }, { once: true });
  T.set('dark');
  eq([T.current(), document.documentElement.dataset.theme, said?.theme, localStorage.getItem('cadence.theme')], ['dark', 'dark', 'dark', 'dark']);
  T.set('purple');
  eq(T.preference(), 'dark');
  T.set('light');
});
await test('the sample week has real dates, a title on everything, and no past-its-time clutter', () => {
  const tasks = Mock.mockTasks();
  ok(tasks.length >= 8);
  for (const t of tasks) ok(t.title && t.id && !Number.isNaN(+new Date(t.due)), t.title);
  eq(new Set(tasks.map((t) => t.id)).size, tasks.length);
  ok(Mock.mockCommitments().every((c) => c.title && c.kind));
  eq(Mock.mockGuideData({ title: 'none such', description: 'd' }), { description: 'd' });
});

// ================================================================ screens
log('Shared pieces and the week (parts.js, week.js, calendar.js)');
const Parts = await import('/src/panel/views/parts.js');
const Week = await import('/src/panel/views/week.js');
const Cal = await import('/src/panel/views/calendar.js');
await test('one ring per activity, plus School and Add activity', () => {
  const st = fresh();
  const tiles = dom(Parts.ringsDeck()).querySelectorAll('.ring-tile');
  const active = st.commitments.filter((c) => !c.archived).length;
  // School has a ring only while there is schoolwork this week, so late on a Sunday there is none
  const school = dom(Parts.ringsDeck()).querySelectorAll('.ring-tile[aria-label="School this week"]').length;
  ok(school <= 1);
  eq(tiles.length, active + 1 + school);
  eq(dom(Parts.ringsDeck({ withAdd: false })).querySelectorAll('.ring-tile.add').length, 0);
});
await test('an empty day says so, and an activity\'s title is text, never markup', () => {
  const st = fresh({ empty: true });
  ok(Parts.timeline('2020-01-05', { emptyText: 'Nothing here.' }).includes('Nothing here.'), 'a Sunday with nothing on it');
  st.commitments = [{ ...Mock.mockCommitments()[0], title: EVIL }];
  noEvil(Parts.ringsDeck(), 'ringsDeck');
});
await test('a schedule reads as days and times, or as times a week', () => {
  const days = (d) => d.join(',');
  ok(Parts.scheduleLabel({ schedule: { mode: 'fixed', days: [1, 3], start: '15:30', end: '17:00' } }, days).startsWith('1,3 · '));
  eq(Parts.scheduleLabel({ schedule: { mode: 'flexible' }, target: { sessions: 3, minutes: 30 }, time: 'evening' }, days), '3× a week · 30m · evenings');
});
await test('the week dots say how many of the last eight weeks were met', () => {
  const st = fresh({ empty: true });
  const c = Mock.mockCommitments()[0];
  st.checkins = [];
  const el = dom(Parts.weekDots(c)).querySelector('.week-dots');
  eq([el.children.length, el.getAttribute('aria-label')], [8, '0 of the last 8 weeks hit']);
});
await test('the week is Monday to Sunday, and the next one is seven days on', () => {
  fresh();
  const a = Week.shownWeek();
  app.weekOffset = 1;
  const b = Week.shownWeek();
  eq([a.length, a[0].getDay(), a[6].getDay()], [7, 1, 0]);
  eq(Math.round((b[0] - a[0]) / 86400000), 7);
});
await test('each thing is one of four kinds, and the legend names those four', () => {
  eq([Week.kindOf({ type: 'busy', source: 'school' }), Week.kindOf({ type: 'busy' }), Week.kindOf({ type: 'fixed' }), Week.kindOf({ type: 'session' }), Week.kindOf({ type: 'session', commitment: {} })],
    ['school', 'event', 'activity', 'work', 'activity']);
  eq(Week.LEGEND.map((l) => l[0]), ['school', 'event', 'activity', 'work']);
});
await test('what is due on a day is listed earliest first', () => {
  const st = fresh({ empty: true });
  const day = new Date(Date.now() + 3 * 86400000);
  const at = (h) => { const d = new Date(day); d.setHours(h, 0, 0, 0); return d.toISOString(); };
  st.tasks = { b: { id: 'b', title: 'b', due: at(20), estimateMin: 30, status: 'todo' }, a: { id: 'a', title: 'a', due: at(9), estimateMin: 30, status: 'todo' } };
  const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  eq(Week.dueOn(key).map((t) => t.id), ['a', 'b']);
});
await test('three events at once fold into one column and a "+2" marker', () => {
  const st = fresh({ empty: true });
  const d = new Date(Week.shownWeek()[2]);
  const at = (h) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x.toISOString(); };
  st.busy = ['one', 'two', 'three'].map((title, i) => ({ id: `e${i}`, title, source: 'manual', start: at(16), end: at(17) }));
  const grid = dom(Week.weekGrid());
  eq(grid.querySelectorAll('.wg-day').length, 7);
  eq(grid.querySelector('.wg-block.more b')?.textContent, '+2');
});
await test('the calendar shows a grid for a week and a day strip for a day', () => {
  fresh();
  ok(Cal.viewCalendar().includes('wg-') || Cal.viewCalendar().includes('strip'));
  app.calMode = 'day';
  const day = dom(Cal.viewCalendar());
  eq(day.querySelectorAll('.daychip').length, 7);
  eq(day.querySelector('form[data-form="calendar-add"] button').textContent, 'Add to calendar');
});
await test('a source that is failing is named at the top of the calendar', () => {
  const st = fresh();
  st.sources.canvasFeed = { enabled: true, error: 'nope', events: [] };
  ok(Cal.viewCalendar().includes('is not syncing'));
});
await test('what is typed into "Add to calendar" goes to the assistant, and nothing blank does', () => {
  let said = [];
  const hear = (e) => said.push(e.detail);
  document.addEventListener('cadence:act', hear);
  const form = document.createElement('form');
  for (const text of ['  ', 'Dentist Thursday at 3']) { const d = new FormData(); d.set('text', text); Cal.submitActions['calendar-add'](form, d); }
  document.removeEventListener('cadence:act', hear);
  eq(said, [{ act: 'agent-say', text: 'Dentist Thursday at 3' }]);
});

log('Today, School and Activities (today.js, plan.js, activities.js, commitments.js)');
const Calendars = await import('/src/panel/views/calendars.js');
const Fwd = await import('/src/panel/forwarding.js');
const Sources = await import('/src/lib/sources/sources.js');
/** An account in the database, stood in for: what each request asked, and set answers. */
function fakeCloud({ anonymous = false, inbox = null, events = [] } = {}) {
  const asked = [];
  return {
    asked, signedIn: true,
    user: () => ({ id: '00000000-0000-4000-8000-000000000001', email: anonymous ? '' : 'sam@school.org', anonymous }),
    rest: async (path, opts = {}) => {
      asked.push([path, opts.body || null]);
      if (path.startsWith('rpc/start_mail_forwarding')) { inbox ||= { token: '3f9a0c1b2d4e', confirm_code: null, confirm_at: null, last_mail_at: null }; return {}; }
      if (path.startsWith('rpc/stop_mail_forwarding')) { inbox = null; events = []; return null; }
      if (path.startsWith('rpc/hide_forwarded_event')) { const had = events.some((e) => e.id === opts.body.p_id); events = events.filter((e) => e.id !== opts.body.p_id); return had; }
      if (path.startsWith('mail_inboxes')) return inbox ? [inbox] : [];
      if (path.startsWith('forwarded_events')) return events.map((event) => ({ event, hidden: false }));
      throw new Error(`unexpected ${path}`);
    }
  };
}
const { loadState } = await import('/src/lib/store.js');
/** A signed-in account's week, saved, with the policy notice already seen so no sheet opens. */
const cloudWeek = () => { const st = fresh({ mode: 'cloud' }); st.profile.policySeen = '2099-01-01'; return st; };
const storedBefore = await loadState();
const fwdEvent = (title = 'Practice: this week') => ({
  id: 'mail_fw0123456789abcdef01234567_0', title, start: '2026-12-17T16:30:00', end: '2026-12-17T18:00:00', allDay: false, busy: true,
  source: 'mail', calendarName: 'From email', url: null,
  mail: { kind: 'practice', quote: 'Practice is moved to Thursday from 4:30 pm to 6 pm.', from: 'Coach Lee', fromKey: 'lee@school.org', subject: 'This week', date: '2026-12-17', startTime: '16:30', endTime: '18:00', forwarded: true }
});
await test('forwarding: a guest is told it needs an account, and is offered nothing to press', () => {
  fresh({ mode: 'cloud' });
  app.cloud = fakeCloud({ anonymous: true });
  const html = Calendars.viewCalendars();
  ok(html.includes('Forward email to Cadence') && html.includes('Guests cannot forward email'), 'the card says so');
  ok(!html.includes('data-act="forward-on"'), 'no Get my address button');
});
await test('forwarding: an account turns it on, sees its address, Gmail\'s code and the events, drawn as email events', async () => {
  await saveState(cloudWeek());
  const cloud = fakeCloud({ events: [fwdEvent('<b id="evil">x</b>')] });
  app.cloud = cloud;
  ok(Calendars.viewCalendars().includes('data-act="forward-on"'), 'Get my Cadence address is offered');
  await Fwd.turnOn();
  ok(cloud.asked.some(([p, b]) => p === 'rpc/start_mail_forwarding' && typeof b.p_tz === 'string'), 'it sends the time zone');
  let html = Calendars.viewCalendars();
  ok(html.includes('3f9a0c1b2d4e@cadencestudy.com'), 'the address');
  ok(html.includes('1 event from forwarded email'), 'how many events');
  ok(html.includes('How to forward from Gmail') && html.includes('Forward a copy of incoming mail'), 'the steps');
  const drawn = Sources.sourceEvents(app.S).filter((e) => e.id.startsWith('mail_fw'));
  eq(drawn.map((e) => e.source), ['mail'], 'drawn as an email event');
  // Gmail's code shows once it has come.
  cloud.rest = ((rest) => async (path, o) => (path.startsWith('mail_inboxes') ? [{ token: '3f9a0c1b2d4e', confirm_code: '123456789', confirm_at: new Date().toISOString(), last_mail_at: new Date().toISOString() }] : rest(path, o)))(cloud.rest);
  await Fwd.loadForwarding();
  html = Calendars.viewCalendars();
  ok(html.includes('Gmail sent a confirmation code: 123456789'), 'the code');
  const link = 'https://mail-settings.google.com/mail/vf-%5Babc%5D-1234567890';
  cloud.rest = ((rest) => async (path, o) => (path.startsWith('mail_inboxes') ? [{ token: '3f9a0c1b2d4e', confirm_code: link, confirm_at: new Date().toISOString(), last_mail_at: new Date().toISOString() }] : rest(path, o)))(cloud.rest);
  await Fwd.loadForwarding();
  eq(dom(Calendars.viewCalendars()).querySelector('a[href*="/mail/vf-"]')?.getAttribute('href'), link, 'a button to confirm in Gmail');
  cloud.rest = ((rest) => async (path, o) => (path.startsWith('mail_inboxes') ? [{ token: '3f9a0c1b2d4e', confirm_code: 'https://evil.test/mail/vf-1234567890', confirm_at: new Date().toISOString() }] : rest(path, o)))(cloud.rest);
  await Fwd.loadForwarding();
  ok(!Calendars.viewCalendars().includes('evil.test'), 'no other link is ever shown');
  // "I confirmed it" puts the box away and it stays away; a later email does too.
  const at = new Date().toISOString();
  const answer = (row) => { cloud.rest = ((rest) => async (path, o) => (path.startsWith('mail_inboxes') ? [row] : rest(path, o)))(cloud.rest); };
  answer({ token: '3f9a0c1b2d4e', confirm_code: link, confirm_at: at, last_mail_at: at });
  await Fwd.loadForwarding();
  await Calendars.actions['forward-confirmed']();
  await Fwd.loadForwarding();
  ok(!Calendars.viewCalendars().includes('Confirm in Gmail'), 'put away, and stays away');
  answer({ token: '3f9a0c1b2d4e', confirm_code: link, confirm_at: new Date(Date.now() - 1000).toISOString(), last_mail_at: new Date().toISOString() });
  await Fwd.loadForwarding();
  ok(!Calendars.viewCalendars().includes('Confirm in Gmail'), 'gone once a later email came');
  html = Calendars.viewCalendars();
  noEvil(html, 'the forwarding card');
});
await test('forwarding: Delete hides an event in the account, Undo brings it back, and Turn off clears everything', async () => {
  await saveState(cloudWeek());
  const cloud = fakeCloud({ events: [fwdEvent()] });
  app.cloud = cloud;
  await Fwd.turnOn();
  const id = fwdEvent().id;
  ok(Fwd.isForwarded(id), 'a forwarded id');
  ok(await core.deleteMailEvent(id), 'deleted');
  eq(Fwd.forwarded().events.length, 0);
  ok(cloud.asked.some(([p, b]) => p === 'rpc/hide_forwarded_event' && b.p_id === id && b.p_hidden === true), 'hidden in the account');
  cloud.rest = ((rest) => async (path, o) => (path.startsWith('rpc/hide_forwarded_event') && o.body.p_hidden === false ? true : rest(path, o)))(cloud.rest);
  eq((await core.undoMailEvent(id)).ok, true, 'Undo');
  eq(Fwd.forwarded().events.map((e) => e.id), [id]);
  await Fwd.turnOff();
  eq([Fwd.forwarded().enabled, Fwd.forwarded().events.length, Fwd.forwarded().address], [false, 0, '']);
  ok(Calendars.viewCalendars().includes('data-act="forward-on"'), 'it can be turned on again');
  app.cloud = null;
});
await test('forwarding: a later "moved" email replaces the practice, "cancelled" takes it off, and a deleted one stays replaced', () => {
  const row = (n, date, time, quote, received, extra = {}, hidden = false) => {
    const e = fwdEvent('Practice: Swim practice');
    return { hidden, event: { ...e, id: `mail_fw${String(n).repeat(24)}_0`, start: `${date}T${time}:00`, end: `${date}T${time}:00`, ...extra,
      mail: { ...e.mail, engine: 'rules', messageId: `fw${n}`, received, date, startTime: time, endTime: '', quote, kind: extra.kind || 'practice' } } };
  };
  const first = row(1, '2026-12-17', '16:00', 'Swim practice is Thursday at 4 pm.', '2026-12-14T18:00:00Z');
  const moved = row(2, '2026-12-18', '17:00', 'Swim practice moved from Thursday to Friday at 5 pm.', '2026-12-15T18:00:00Z');
  eq(Fwd.settle([moved, first]).events.map((e) => e.mail.date), ['2026-12-18'], 'only the new time');
  eq(Fwd.settle([moved, first]).gone, [first.event.id], 'the old one is hidden in the account');
  eq(Fwd.settle([{ ...moved, hidden: true }, first]).events, [], 'deleting the new one does not bring the old one back');
  const off = row(3, '2026-12-17', '00:00', 'Swim practice on Thursday is cancelled.', '2026-12-15T19:00:00Z', { kind: 'cancelled' });
  off.event.mail.startTime = '';
  eq(Fwd.settle([off, first]).events, [], 'cancelled: it comes off');
});
const TodayView = await import('/src/panel/views/today.js');
await test('forwarding counts as email once mail has come, and Today\'s email button leads to it', () => {
  const st = cloudWeek();
  app.cloud = fakeCloud();
  ok(TodayView.viewToday().includes('Forward it to your own Cadence address'), 'the email row offers forwarding');
  st.sources.forwarded = { ...st.sources.forwarded, enabled: true, address: 'x@cadencestudy.com' };
  eq(core.connections(st).email.on, false, 'an address alone is not connected yet');
  st.sources.forwarded.lastMailAt = new Date().toISOString();
  eq(core.connections(st).email.on, true);
  app.cloud = null;
});
await saveState(storedBefore);

const Today = await import('/src/panel/views/today.js');
const Plan = await import('/src/panel/views/plan.js');
const Acts = await import('/src/panel/views/activities.js');
const Com = await import('/src/panel/views/commitments.js');
await test('a new week offers ways to start; a full one greets the student by name', () => {
  fresh({ empty: true });
  ok(Today.viewToday().includes('Your week starts here'));
  fresh();
  const html = Today.viewToday();
  ok(dom(html).querySelector('.today-hero h1').textContent.includes('Sam'));
  ok(dom(html).querySelector('.rings'));
});
await test('with no assignments, School says so and offers to connect Canvas', () => {
  fresh({ empty: true });
  const html = Plan.viewPlan();
  ok(html.includes('No assignments yet') && html.includes('data-act="canvas-feed-sheet"'));
});
await test('Today leads with Canvas, a calendar and email until all three are connected; "Not now" puts it away', () => {
  const st = fresh();
  const names = () => [...dom(Today.viewToday()).querySelectorAll('.connect .integration .t')].map((e) => e.textContent);
  let card = dom(Today.viewToday()).querySelector('.connect');
  ok(card, 'no card');
  eq(names(), ['Canvas', 'Calendar', 'Email']);
  eq(card.querySelectorAll('.btn.primary').length, 1, 'main buttons');
  ok(card.querySelector('.btn.primary[data-act="canvas-feed-sheet"]'), 'Canvas is not the main button');
  st.sources.canvasFeed = { ...st.sources.canvasFeed, enabled: true, lastSync: new Date().toISOString() };
  card = dom(Today.viewToday()).querySelector('.connect');
  ok(/Connected · synced/.test(card.textContent), 'Canvas does not say it is connected');
  ok(card.querySelector('.btn.primary[data-act="calendar-setup"]'), 'the calendar is not next');
  st.sources.googleFeed = { ...st.sources.googleFeed, enabled: true };
  st.sources.mail = { ...(st.sources.mail || {}), enabled: true };
  ok(!dom(Today.viewToday()).querySelector('.connect'), 'all three connected, and the card is still there');
  st.sources.mail.enabled = false;
  st.prompts = { connect: Date.now() };
  ok(!dom(Today.viewToday()).querySelector('.connect'), '"Not now" did not put it away');
  st.prompts = { connect: Date.now() - 8 * 86400000, canvas: Date.now() };
  eq(names(), ['Calendar', 'Email'], 'a school with no Canvas');
  st.settings.role = 'teacher';
  ok(!dom(Today.viewToday()).querySelector('.connect'), 'shown to a teacher');
});
await test('the Connections box is beside Today and the Calendar, and says what to add', () => {
  const st = fresh();
  st.prompts = { connect: Date.now() };
  for (const html of [Today.side(), Plan.weekShape()]) {
    const box = dom(html).querySelector('.conn-box');
    ok(box, 'no box');
    eq([...box.querySelectorAll('.conn-state')].map((e) => e.textContent), ['Add', 'Add', 'Add']);
    ok(box.querySelector('[data-act="canvas-feed-sheet"]') && box.querySelector('[data-act="calendar-setup"]'));
  }
  st.sources.canvasFeed = { ...st.sources.canvasFeed, enabled: true };
  eq(dom(Today.side()).querySelector('.conn-state').textContent, 'Connected');
});
await test('connections() says what is connected and what is wrong; the header button says Connect, then Sync', () => {
  const st = fresh();
  eq(Object.values(core.connections(st)).map((c) => c.on), [false, false, false]);
  st.sources.outlookFeed = { ...st.sources.outlookFeed, enabled: true, lastSync: '2026-12-01T00:00:00.000Z', error: 'Not found' };
  st.sources.mail = { ...(st.sources.mail || {}), enabled: true, lastSync: '2026-12-02T00:00:00.000Z' };
  const c = core.connections(st);
  eq([c.canvas.on, c.calendar.on, c.calendar.at, c.calendar.error, c.email.on], [false, true, '2026-12-01T00:00:00.000Z', 'Not found', true]);
  ok(!core.syncBusy());
});
await test('work planned after it is due is named the same way on Today and beside the Calendar', async () => {
  const { riskNames } = await import('/src/panel/views/parts.js');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(9, 0, 0, 0); return d.toISOString(); };
  const late = [{ title: 'Demo Day', due: day(1), late: true, finishes: day(4) }, { title: EVIL, due: day(1), late: true, finishes: day(5) }, { title: 'Essay', due: day(2), late: true, finishes: day(3) }];
  const said = riskNames(late);
  ok(/^Demo Day \(due tomorrow, done \w+\) and /.test(said), said);
  ok(!said.includes('Essay'), 'more than two named');
  noEvil(said, 'late work');
  eq(riskNames([{ title: 'Piano', commitmentId: 'piano' }]), 'Piano');
});
await test('assignments are grouped, an opened one shows its steps, and titles are text', () => {
  const st = fresh();
  const rows = dom(Plan.viewPlan()).querySelectorAll('.task');
  ok(rows.length >= 3);
  const id = rows[0].querySelector('[data-act="toggle-task"]').dataset.id;
  app.openTask = id;
  ok(dom(Plan.viewPlan()).querySelector('.task.open'));
  st.tasks[id].title = EVIL;
  noEvil(Plan.viewPlan(), 'School');
});
await test('beside the calendar, the next seven days are listed and the fit is stated', () => {
  fresh();
  const side = dom(Plan.weekShape());
  ok(side.querySelectorAll('.load-row').length <= 7 && side.querySelectorAll('.load-row').length > 0);
  ok(/Everything fits|No free time|Planned, but after/.test(side.textContent));
  ok(Plan.side('school').includes('Start these first'));
});
await test('no activities shows the invitation; with some, each is listed with this week\'s count', () => {
  fresh({ empty: true });
  ok(Acts.viewActivities().includes('No activities yet'));
  const st = fresh();
  eq(dom(Acts.viewActivities()).querySelectorAll('.card.flush .item').length, st.commitments.filter((c) => !c.archived).length);
});
await test('the record keeps each description within the application\'s limit and escapes notes', () => {
  const st = fresh();
  st.checkins.push({ id: 'k', commitmentId: st.commitments[0].id, at: new Date().toISOString(), date: '2026-01-05', minutes: 60, note: EVIL, feel: 'good' });
  const html = Acts.viewRecord();
  noEvil(html, 'record');
  for (const m of html.matchAll(/(\d+)\/(\d+)<\/span>/g)) ok(+m[1] <= +m[2], m[0]);
  ok(Acts.viewReview().includes('Go back'));
});
await test('a preset activity has a schedule and a target, and an unknown kind still works', () => {
  for (const kind of ['practice', 'sport', 'club', 'service', 'work', 'study', 'project', 'wellness', 'no-such-kind']) {
    const c = Com.presetCommitment(kind);
    ok(c.id && c.title !== undefined && c.schedule?.mode && c.target?.sessions >= 1, kind);
  }
  ok(Com.presetCommitment('sport').schedule !== Com.presetCommitment('sport').schedule, 'presets must not be shared');
});
await test('the new-activity sheet opens with a name box and closing it saves nothing', async () => {
  fresh({ empty: true });
  const done = Com.commitmentEditor();
  await sleep(50);
  ok($('#sheet').open && $('#sheet input[name="title"]'));
  $('#sheet').close();
  eq(await done, null);
  eq(app.S.commitments.length, 0);
});

log('Create, memory, setup questions and email events (create.js, memory.js, onboarding.js, mail.js)');
const Create = await import('/src/panel/views/create.js');
const Mem = await import('/src/panel/views/memory.js');
const Ob = await import('/src/panel/views/onboarding.js');
const Mail = await import('/src/panel/views/mail.js');
await test('Create shows a draft form only once there is a draft', () => {
  const st = fresh();
  ok(!dom(Create.viewCreate()).querySelector('form[data-form="save-draft"]'));
  st.draft = { title: EVIL, due: new Date().toISOString(), points: 10 };
  const html = Create.viewCreate();
  ok(dom(html).querySelector('form[data-form="save-draft"]'));
  noEvil(html, 'Create');
});
await test('what Cadence knows lists the notes, as text, each with Forget', () => {
  const st = fresh({ empty: true });
  ok(Mem.viewMemory().includes('Nothing yet'));
  st.memory = { learn: true, notes: [{ id: 'm1', text: EVIL, by: 'you', at: new Date().toISOString() }], prefs: {}, seen: { starts: [], focus: [], pushes: [] }, ignore: {} };
  const html = Mem.viewMemory();
  noEvil(html, 'memory');
  ok(dom(html).querySelector('[data-act="memory-forget"][data-id="m1"]'));
});
await test('setup asks what you do first, marks a picked tile, then Canvas, then school', () => {
  fresh({ empty: true });
  ok(Ob.viewOnboarding().includes('What do you do outside class?'));
  eq(Ob.obStep(), 'activities');
  app.ob.picks = ['sport'];
  ok(dom(Ob.viewOnboarding()).querySelector('[data-kind="sport"]').getAttribute('aria-pressed') === 'true');
  app.ob.step = 1;
  ok(Ob.viewOnboarding().includes('Bring in your homework from Canvas'));
  app.ob.step = 2;
  ok(Ob.viewOnboarding().includes('data-act="school-sheet"'));
});
await test('opening an email event that has gone says so', async () => {
  fresh();
  await Mail.mailEventSheet('nope');
  ok($('#toast').textContent.includes('no longer on your calendar'));
});
await test('an email event shows the words it came from, as text', async () => {
  const st = fresh();
  const start = new Date(Date.now() + 86400000).toISOString();
  st.sources.mail = { ...st.sources.mail, enabled: true, events: [{ id: 'e1', title: 'Practice', start, end: start, mail: { from: 'Coach', subject: 'x', quote: EVIL, kind: 'practice' } }] };
  const done = Mail.actions['open-mail-event']({ dataset: { id: 'e1' } });
  await sleep(50);
  ok($('#sheet').open && !$('#sheet #evil'));
  eq($('#sheet .mail-quote').textContent, EVIL);
  $('#sheet').close();
  await done;
});

log('Account, deleting, calendars and sign-in (account.js, manage.js, calendars.js, signin.js, startArt.js)');
const Acct = await import('/src/panel/views/account.js');
const Manage = await import('/src/panel/views/manage.js');
const Cals = await import('/src/panel/views/calendars.js');
const Signin = await import('/src/panel/views/signin.js');
const { startArt } = await import('/src/panel/views/startArt.js');
await test('the Account page has Sign Out and no way to delete; deleting is one screen further', () => {
  for (const mode of ['cloud', 'guest', 'local']) {
    fresh({ mode });
    const html = Acct.viewAccount();
    ok(html.includes('data-act="account-signout"'), mode);
    ok(!html.includes('delete-open') && !html.includes('delete-forever'), mode);
    ok(Manage.viewManage().includes('data-act="delete-open"'), mode);
  }
});
await test('deleting reads what goes first, then needs the word, and nothing is deleted without it', async () => {
  fresh({ mode: 'local' });
  core.setRender(() => { $('#view').innerHTML = Manage.viewDelete(); });
  core.render();
  ok($('#view').textContent.includes('This is permanent') && !$('#delete-word'));
  Manage.actions['delete-next']?.();
  ok($('#delete-word'), 'the confirm screen');
  const press = async (word) => { $('#delete-word').value = word; await Manage.actions['delete-forever'](); await sleep(20); };
  await press('');
  ok($('#view').textContent.includes('Type the word DELETE'));
  await press('delete');
  ok($('#view').textContent.includes('capital letters'));
  eq(app.S.account.mode, 'local', 'nothing was deleted');
  core.setRender(() => {});
  app.deleting = null;
});
await test('the website offers calendar links, and names the extension for Gmail', () => {
  fresh();
  const page = dom(Cals.viewCalendars());
  const text = page.textContent;
  for (const name of ['Canvas calendar feed', 'Google Calendar link', 'Outlook calendar link', 'iCloud calendar link']) ok(text.includes(name), name);
  ok(text.includes('Gmail are in the Chrome extension'));
  ok([...page.querySelectorAll('a[target="_blank"]')].every((a) => a.rel.includes('noopener')));
});
await test('start offers three ways in, and only creating an account asks for the 13 or older box', () => {
  fresh({ mode: 'none', empty: true });
  const start = dom(Signin.viewSignIn()).textContent;
  for (const t of ['Create Account', 'Sign In', 'Continue as Guest']) ok(start.includes(t), t);
  app.signin.step = 'create';
  ok(dom(Signin.viewSignIn()).querySelector('#consent'));
  app.signin.step = 'signin';
  ok(!dom(Signin.viewSignIn()).querySelector('#consent'));
  app.signin.step = 'deleted'; app.signin.was = 'guest';
  ok(Signin.viewSignIn().includes('Your guest data was deleted'));
});
await test('a page link stays on this site on the web', () => eq(Signin.pageUrl('privacy.html').endsWith('privacy.html'), true));
await test('the start picture shows five school days, and links the sample week only when given one', () => {
  eq(dom(startArt()).querySelectorAll('.start-art > ol > li').length, 5);
  ok(!startArt().includes('<a '));
  eq(dom(startArt({ demoUrl: '/demo.html?a="b' })).querySelector('a').getAttribute('href'), '/demo.html?a="b');
});

log('The assistant panel, Insights and search (agent.js, insights.js, palette.js)');
const Agent = await import('/src/panel/views/agent.js');
const Insights = await import('/src/panel/views/insights.js');
const Palette = await import('/src/panel/views/palette.js');
await test('the assistant starts with suggestions, then shows each message as text', () => {
  fresh();
  ok(dom(Agent.agentPanel()).querySelectorAll('.ag-starter').length === 4);
  app.agent.thread = [{ role: 'you', text: EVIL }, { role: 'agent', text: EVIL, list: [EVIL] }];
  const html = Agent.agentPanel();
  noEvil(html, 'assistant');
  eq(dom(html).querySelectorAll('.ag-msg').length, 2);
});
await test('the assistant warns when few questions are left, and lists saved chats', () => {
  fresh();
  Agent.ensureAgent().remaining = 0;
  ok(Agent.agentPanel().includes('last AI question for today'));
  app.agent.showChats = true;
  app.agent.chats = [{ id: 'c1', title: EVIL, updatedAt: new Date().toISOString(), thread: [{ role: 'you', text: 'a' }] }];
  const html = Agent.agentPanel();
  noEvil(html, 'chat list');
  ok(html.includes('1 message'));
});
await test('Insights asks a signed-out person to sign in, and says when the account is not the owner', async () => {
  fresh();
  Insights.openInsights();
  ok(Insights.viewInsights().includes('Sign in with your email first'));
  fresh({ mode: 'cloud' });
  app.cloud = { signedIn: true, rest: async () => { throw new Error('not allowed'); } };
  Insights.actions['insights-refresh']();
  await sleep(20);
  ok(Insights.viewInsights().includes('person who runs Cadence'));
});
await test('search lists actions and matches, and a word that matches nothing says so', async () => {
  fresh();
  Palette.openPalette();
  const dlg = $('dialog.palette');
  ok(dlg.open && dlg.querySelectorAll('button.res').length > 5);
  const input = dlg.querySelector('input');
  input.value = 'zzzzqq';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  ok(dlg.querySelector('.results').textContent.includes('No matches'));
  dlg.close();
});

log('The save card, the tour, calendar setup and the homepage tour (savePrompt.js, tour.js, setup.js, autoplay.js)');
const Save = await import('/src/panel/savePrompt.js');
const Tour = await import('/src/panel/tour.js');
const Setup = await import('/src/panel/setup.js');
const Auto = await import('/src/panel/autoplay.js');
await test('the save card is for a guest with something to keep, at most twice and not within a week', () => {
  const st = fresh({ mode: 'guest' });
  eq(Save.saveDue(st), true);
  eq(Save.saveDue({ ...st, account: { mode: 'local' } }), false);
  eq(Save.saveDue({ ...st, profile: {} }), false);
  const later = (n, days) => Save.saveDue({ ...st, prompts: { saveLater: n, saveLaterAt: Date.now() - days * 86400000 } });
  eq([later(1, 1), later(1, 8), later(2, 30)], [false, true, false]);
  eq(Save.saveDue(fresh({ mode: 'guest', empty: true })), false);
});
await test('Maybe Later hides the card and remembers it', async () => {
  const st = fresh({ mode: 'guest' });
  await saveState(st);
  Save.renderSavePrompt(false);
  ok(!$('#save-prompt').hidden && $('#save-prompt').textContent.includes('Want to save your progress?'));
  Save.renderSavePrompt(true);
  ok($('#save-prompt').hidden, 'not over a sign-in screen');
  Save.renderSavePrompt(false);
  await Save.actions['save-later']();
  eq([$('#save-prompt').hidden, app.S.prompts.saveLater], [true, 1]);
});
await test('the tour waits for the tabs, shows the first stop, and Skip ends it', async () => {
  fresh();
  app.S.tourSeen = false;
  $('#tabs').hidden = true;
  eq(Tour.startTour({ force: true }), false);
  const root = $('#root');
  root.style.cssText = 'position:static;left:0';
  $('#tabs').hidden = false;
  $('#tabs').innerHTML = ['today', 'calendar'].map((t) => `<button class="tab" data-act="tab" data-tab="${t}">${t}</button>`).join('');
  eq(Tour.startTour({ force: true }), true);
  ok($('.tour-title').textContent === 'Today');
  $('[data-tour="skip"]').click();
  await sleep(50);
  ok(!$('.tour'));
  root.style.cssText = '';
  $('#tabs').innerHTML = '';
});
await test('calendar setup opens with four calendars and Skip closes it', async () => {
  fresh({ empty: true });
  Setup.open();
  const dlg = $('#setup');
  eq([dlg.open, dlg.querySelectorAll('.su-row').length], [true, 4]);
  dlg.querySelector('[data-su="toggle"][data-id="canvasFeed"]').click();
  const form = dlg.querySelector('#su-form-canvasFeed');
  form.querySelector('input').value = 'https://example.com/not-a-feed';
  form.requestSubmit();
  await sleep(50);
  ok(dlg.textContent.includes('not a Canvas feed link'));
  dlg.querySelector('[data-su="skip"]').click();
  await sleep(50);
  ok(!dlg.open);
});
await test('the homepage tour never runs outside the homepage\'s frame', () => {
  eq(Auto.on(), false);
  eq(Auto.markBox(null), null);
  Auto.startAutoplay();
  ok(!document.body.classList.contains('showing'));
});

// ================================================================= app.js
log('The app itself (app.js), in a frame');
await test('the app starts, draws its tabs, switches between them and blocks an empty form with a message', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:800px';
  document.body.append(frame);
  const errors = [];
  await new Promise((r) => { frame.onload = r; frame.src = '/demo.html'; });
  frame.contentWindow.addEventListener('error', (e) => errors.push(e.message));
  const doc = () => frame.contentDocument;
  for (let i = 0; i < 200 && !doc().querySelector('#tabs .tab'); i++) await sleep(50);
  ok(doc().querySelectorAll('#tabs .tab').length >= 4, 'tabs');
  // The demo starts its tour a moment after it opens; skip it first.
  for (let i = 0; i < 40 && !doc().querySelector('[data-tour="skip"]'); i++) await sleep(50);
  doc().querySelector('[data-tour="skip"]')?.click();
  doc().querySelector('[data-act="tab"][data-tab="plan"]').click();
  for (let i = 0; i < 100 && !doc().querySelector('#quick-add'); i++) await sleep(50);
  ok(doc().querySelector('#quick-add'), 'the School tab');
  await sleep(50);          // the app finishes setting up the new screen's forms just after drawing it
  doc().querySelector('form[data-form="quick-add"] button[type="submit"]').click();
  await sleep(100);
  ok(doc().querySelector('#view').textContent.includes('Type the assignment first'), 'a message under the empty box');
  eq(errors, []);
  frame.remove();
});

// put the browser's storage back as it was
for (const k of Object.keys(localStorage)) if (!kept.has(k)) localStorage.removeItem(k);
for (const [k, v] of kept) localStorage.setItem(k, v);

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
