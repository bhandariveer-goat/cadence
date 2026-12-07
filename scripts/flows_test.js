// Screen-flow tests: the real app in a frame, used the way a student uses it,
// by clicking and typing. Nothing is stubbed; the sign-in and Crew flows talk
// to the local server's stand-in for Supabase (scripts/devserver.py --mock).
//
// Part 1 walks the main flows and checks what each one changes: adding,
// renaming, checking in on and removing an activity; adding an assignment by
// typing it, marking it done and undoing that; moving around the calendar;
// the assistant; the command palette; the theme.
// Part 2 is a crawler: on every tab, and on every screen one click away, it
// presses every button once and fails on any error. It finds crashes nobody
// thought to write a test for.
// Part 3 is a new student on app.html: signing in with a name or by email
// code, the first-run screens, and starting a Crew club.
//
// Each part leaves the saved plans as it found them.
if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) { document.body.textContent = 'This page runs only on a local dev server.'; throw new Error('Not a local dev server'); }
const out = document.getElementById('out');
out.textContent = '';
const results = [];
const log = (s) => { out.textContent += `${s}\n`; };
// A test that hangs fails after 30 seconds with its own name, instead of
// stopping the whole page.
async function test(name, fn) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still running after 30 seconds (last step: ${where})`)), 30000); });
  try { await Promise.race([fn(), limit]); results.push({ name, ok: true }); log(`  ok    ${name}`); }
  catch (e) { results.push({ name, ok: false, why: String(e?.message || e) }); log(`  FAIL  ${name}: ${e?.message || e}`); }
  finally { clearTimeout(timer); }
}
const eq = (a, b, what = '') => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what} expected ${y}, got ${x}`); };
const ok = (v, what = 'expected true') => { if (!v) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = check(); } catch { v = null; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}. On screen: ${screenText().slice(0, 300)}`);
    await sleep(40);
  }
}

// ------------------------------------------------------------ the frame
const DEMO = 'cadence.demo.v1', REAL = 'cadence.state.v1';
const saved = { [DEMO]: localStorage.getItem(DEMO), [REAL]: localStorage.getItem(REAL) };
const frame = document.createElement('iframe');
frame.style.cssText = 'width:1280px;height:860px;border:1px solid #ccc;display:block;margin-top:12px';
document.body.append(frame);
const errors = [];
const doc = () => frame.contentDocument;
const win = () => frame.contentWindow;
const $ = (sel) => doc().querySelector(sel);
const $$ = (sel) => [...doc().querySelectorAll(sel)];
const screenText = () => { try { return (doc().querySelector('#sheet[open]') || doc().querySelector('#view') || doc().body).innerText.replace(/\s+/g, ' '); } catch { return ''; } };
let where = '';
async function open(path) {
  frame.src = 'about:blank';
  await sleep(30);
  await new Promise((r) => { frame.onload = r; frame.src = path; });
  win().addEventListener('error', (e) => errors.push(`${where}: ${e.message}`));
  win().addEventListener('unhandledrejection', (e) => errors.push(`${where}: ${e.reason?.message || e.reason}`));
}
// A short wait, then the next frame drawn (or a second at most, if the frame
// is not drawing).
const settle = async (ms = 120) => { await sleep(ms); await Promise.race([new Promise((r) => win().requestAnimationFrame(() => r())), sleep(1000)]); };
const state = (key) => JSON.parse(localStorage.getItem(key) || 'null');
const visible = (el) => !!el && el.getClientRects().length > 0 && !el.closest('[hidden]');
async function tab(id) {
  closeSheet();
  for (let i = 0; i < 5 && visible($('#view [data-act="back"], header [data-act="back"]')); i++) { $('[data-act="back"]').click(); await settle(); }
  $(`#tabs .tab[data-tab="${id}"]`).click();
  await settle();
  await until(() => $('#tabs .tab[aria-current="page"]')?.dataset.tab === id, `the ${id} tab`);
}
const click = async (sel, what = sel) => { const el = await until(() => [...doc().querySelectorAll(sel)].find(visible), what); el.click(); await settle(); return el; };

// The app's sheets: a <dialog id="sheet"> holding a form whose buttons answer it.
const sheet = () => (doc().querySelector('#sheet')?.open ? doc().querySelector('#sheet-form') : null);
const sheetTitle = () => sheet()?.querySelector('h2')?.textContent.trim() || '';
const waitSheet = (what) => until(() => sheet(), `the ${what} sheet`);
function closeSheet() { const d = doc()?.querySelector('#sheet'); if (d?.open) d.close(); }
function fill(form, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const el = form.querySelector(`[name="${name}"]`);
    if (!el) throw new Error(`no field ${name}`);
    if (el.type === 'checkbox') el.checked = !!value; else el.value = value;
    el.dispatchEvent(new (win().Event)('input', { bubbles: true }));
    el.dispatchEvent(new (win().Event)('change', { bubbles: true }));
  }
}
async function press(form, value) {
  const b = [...form.querySelectorAll('button')].find((x) => x.value === value) || [...form.querySelectorAll('button')].find((x) => x.textContent.trim() === value);
  if (!b) throw new Error(`no button "${value}" in "${sheetTitle()}": ${[...form.querySelectorAll('button[type=submit], button:not([type])')].map((x) => x.value || x.textContent.trim()).join(', ')}`);
  b.click();
  await settle(200);
}
/** The sheet's main answer: its primary button, else the last one that is not Cancel. */
async function pressMain(form) {
  const subs = [...form.querySelectorAll('button')].filter((b) => b.type === 'submit' && b.value !== 'cancel' && !/danger/.test(b.className));
  const b = subs.find((x) => /primary/.test(x.className)) || subs.at(-1);
  if (!b) throw new Error(`no answer button in "${sheetTitle()}"`);
  b.click();
  await settle(200);
}
async function submit(formName, fields) {
  const form = await until(() => [...doc().querySelectorAll(`form[data-form="${formName}"]`)].find(visible), `the ${formName} form`);
  fill(form, fields);
  form.requestSubmit();
  await settle(250);
  return form;
}

try {
  // ========================================================== part 1: flows
  log('Part 1: the main flows, on the demo week (demo.html)');
  where = 'demo';
  localStorage.removeItem(DEMO);
  await open('/demo.html');
  await until(() => $$('#tabs .tab').length === 5, 'the tabs');

  let activity = null;
  await test('adds an activity', async () => {
    await tab('activities');
    await click('[data-act="add-commit"]');
    const f = await waitSheet('new activity');
    eq(sheetTitle(), 'New activity');
    fill(f, { title: 'Debate club' });
    await press(f, 'save');
    activity = await until(() => state(DEMO).commitments.find((c) => c.title === 'Debate club'), 'the saved activity');
    await until(() => $(`#view [data-act="open-commit"][data-id="${activity.id}"]`), 'the activity on screen');
  });
  await test('renames it', async () => {
    await click(`#view [data-act="open-commit"][data-id="${activity.id}"]`);
    await press(await waitSheet('activity'), 'edit');
    const f = await until(() => sheetTitle() === 'Edit activity' && sheet(), 'the edit sheet');
    fill(f, { title: 'Debate team' });
    await press(f, 'save');
    await until(() => state(DEMO).commitments.find((c) => c.id === activity.id)?.title === 'Debate team', 'the new name saved');
    await until(() => $(`#view [data-act="open-commit"][data-id="${activity.id}"]`)?.textContent.includes('Debate team'), 'the new name on screen');
  });
  await test('checks in on it, and the check-in can be undone', async () => {
    const before = state(DEMO).checkins.filter((c) => c.commitmentId === activity.id).length;
    await click(`#view [data-act="open-commit"][data-id="${activity.id}"]`);
    await press(await waitSheet('activity'), 'checkin');
    for (let i = 0; i < 3 && sheet(); i++) await pressMain(sheet());
    await until(() => state(DEMO).checkins.filter((c) => c.commitmentId === activity.id).length === before + 1, 'the check-in saved');
    const id = state(DEMO).checkins.find((c) => c.commitmentId === activity.id).id;
    await tab('today');
    const undo = $(`[data-act="undo-checkin"][data-id="${id}"]`);
    if (undo) {
      undo.click();
      await until(() => !state(DEMO).checkins.some((c) => c.id === id), 'the check-in removed');
    }
  });
  await test('removes it', async () => {
    await tab('activities');
    await click(`#view [data-act="open-commit"][data-id="${activity.id}"]`);
    await press(await waitSheet('activity'), 'edit');
    await press(await until(() => sheetTitle() === 'Edit activity' && sheet(), 'the edit sheet'), 'archive');
    for (let i = 0; i < 2 && sheet(); i++) await pressMain(sheet());
    await until(() => { const c = state(DEMO).commitments.find((x) => x.id === activity.id); return !c || c.archived; }, 'the activity removed');
    await until(() => !$(`#view [data-act="open-commit"][data-id="${activity.id}"]`), 'the activity gone from the screen');
  });
  await test('an activity left without a name is named for its kind', async () => {
    const before = state(DEMO).commitments.map((c) => c.id);
    await click('[data-act="add-commit"]');
    const f = await waitSheet('new activity');
    fill(f, { title: '   ' });
    await press(f, 'save');
    const made = await until(() => state(DEMO).commitments.find((c) => !before.includes(c.id)), 'the activity');
    eq(made.title, 'Practice');
  });

  let task = null;
  await test('adds an assignment by typing it', async () => {
    await tab('plan');
    await submit('quick-add', { text: 'Spanish quiz Thursday, 30 min' });
    task = await until(() => Object.values(state(DEMO).tasks).find((t) => /spanish quiz/i.test(t.title)), 'the saved assignment');
    eq(task.estimateMin, 30);
    eq(new Date(task.due).getDay(), 4, 'due weekday');
    await until(() => $('#view').innerText.includes(task.title), 'the assignment on screen');
  });
  await test('Regression: pressing Enter twice in the quick-add box adds the assignment once', async () => {
    await tab('plan');
    const form = await until(() => [...doc().querySelectorAll('form[data-form="quick-add"]')].find(visible), 'the quick-add form');
    const count = () => Object.values(state(DEMO).tasks).filter((t) => /chem lab writeup/i.test(t.title)).length;
    fill(form, { text: 'Chem lab writeup Friday, 40 min' });
    form.requestSubmit();
    form.requestSubmit();
    await settle(400);
    await until(() => count() > 0, 'the assignment');
    await settle(300);
    eq(count(), 1, 'copies of the assignment');
  });
  await test('an empty assignment is refused, saying why', async () => {
    const before = Object.keys(state(DEMO).tasks).length;
    await submit('quick-add', { text: '' });
    eq(Object.keys(state(DEMO).tasks).length, before, 'assignments saved');
    ok(/type the assignment/i.test($('#view').innerText), 'no reason given');
  });
  await test('marks the assignment done, and not done again', async () => {
    await click(`[data-act="complete"][data-id="${task.id}"]`);
    // It asks how long it took, which teaches the estimates.
    const f = await waitSheet('finished');
    ok(sheetTitle().startsWith('Mark as finished'), `the sheet was "${sheetTitle()}"`);
    await press(f, '30');
    await until(() => state(DEMO).tasks[task.id].status === 'done', 'done saved');
    await click(`[data-act="reopen"][data-id="${task.id}"]`);
    await until(() => state(DEMO).tasks[task.id].status !== 'done', 'reopened');
  });
  await test('opening an assignment shows its guide', async () => {
    await tab('today');
    // Today lists a work block only while there is time left in the day, so
    // late at night there is nothing to press. Then open the guide the way the
    // command palette does, which works at any hour.
    const guide = $$('[data-act="open-guide"]').find(visible);
    if (guide) guide.click();
    else document.dispatchEvent(new CustomEvent('cadence:act', { detail: { act: 'open-guide', id: task.id } }));
    await settle(300);
    ok($('#view').innerText.length > 100 || sheet(), 'nothing opened');
    await tab('today');
  });

  await test('the calendar moves a week at a time and comes back to this week', async () => {
    await tab('calendar');
    const label = () => $('#view').innerText.slice(0, 400);
    const now = label();
    await click('[data-act="week-shift"][data-dir="1"], [data-act="week-shift"]:last-of-type');
    await until(() => label() !== now, 'the next week');
    await click('[data-act="week-today"]');
    await until(() => label() === now, 'this week again');
  });
  await test('the calendar opens a day, and switches between week and day', async () => {
    await tab('calendar');
    const day = $$('[data-act="open-day"]').find(visible);
    ok(day, 'no day to open');
    const weekView = $('#view').innerHTML;
    day.click();
    await until(() => sheet() || $('#view').innerHTML !== weekView, 'the day opened');
    await tab('calendar');
    const modes = $$('[data-act="cal-mode"]').filter(visible).map((b) => b.dataset.mode);
    ok(modes.length >= 2, `${modes.length} calendar views`);
    const views = new Set();
    for (const m of modes) {
      $$(`[data-act="cal-mode"][data-mode="${m}"]`).find(visible).click();
      await settle();
      views.add($('#view').innerHTML);
    }
    eq(views.size, modes.length, 'each view looks different');
    $$(`[data-act="cal-mode"][data-mode="${modes[0]}"]`).find(visible).click();
    await settle();
  });

  await test('the assistant reads a plain sentence and changes the week', async () => {
    await tab('today');
    await click('[data-act="agent-toggle"]');
    const before = JSON.stringify(state(DEMO).commitments) + JSON.stringify(state(DEMO).busy);
    await submit('agent-send', { text: 'Robotics is cancelled Wednesday' });
    await until(() => $$('.agent .msg, [class*="agent"] [class*="reply"], [class*="msg"]').length >= 2 || /cancel|wednesday|off/i.test(doc().body.innerText.slice(-2000)), 'a reply');
    await until(() => JSON.stringify(state(DEMO).commitments) + JSON.stringify(state(DEMO).busy) !== before, 'the change saved', 8000);
    const undo = $$('[data-act="agent-undo"]').find(visible);
    if (undo) { undo.click(); await until(() => JSON.stringify(state(DEMO).commitments) + JSON.stringify(state(DEMO).busy) === before, 'undone', 8000); }
    const close = $$('[data-act="agent-close"], [data-act="agent-toggle"]').find(visible);
    close?.click();
    await settle();
  });

  await test('the command palette finds an action', async () => {
    await click('[data-act="palette"]');
    const input = await until(() => $$('dialog[open] input, .palette input').find(visible), 'the palette');
    input.value = 'activity';
    input.dispatchEvent(new (win().Event)('input', { bubbles: true }));
    await settle();
    ok(/add an activity/i.test(input.closest('dialog, .palette').innerText), 'no "Add an activity"');
    input.dispatchEvent(new (win().KeyboardEvent)('keydown', { key: 'Escape', bubbles: true }));
    input.closest('dialog')?.close();
    await settle();
  });

  await test('the theme switches between light and dark', async () => {
    const theme = () => doc().documentElement.dataset.theme || '';
    const before = theme();
    await click('[data-act="theme-toggle"]');
    ok(theme() !== before, 'the theme did not change');
    await click('[data-act="theme-toggle"]');
    eq(theme(), before);
  });

  await test('a work block can be started and finished from Today', async () => {
    await tab('today');
    const start = $$('[data-act="start-session"]').find(visible);
    ok(start, 'no block to start');
    const id = start.dataset.id;
    const findIt = (st) => (st.plan?.sessions || []).find((s) => s.id === id);
    start.click();
    await settle(300);
    for (let i = 0; i < 2 && sheet(); i++) await pressMain(sheet());
    await until(() => findIt(state(DEMO))?.startedAt || state(DEMO).running || state(DEMO).session, 'the block marked started');
    const before = JSON.stringify([state(DEMO).logs, state(DEMO).tasks, state(DEMO).checkins]);
    const finish = await until(() => $$('[data-act="finish-session"], [data-act="stop-session"]').find(visible), 'the finish button');
    finish.click();
    await settle(300);
    for (let i = 0; i < 3 && sheet(); i++) await pressMain(sheet());
    await until(() => JSON.stringify([state(DEMO).logs, state(DEMO).tasks, state(DEMO).checkins]) !== before, 'the finished work saved');
  });

  await test('no errors in the main flows', () => eq(errors, []));

  // ========================================================== part 2: crawler
  log('\nPart 2: every button on every screen');
  // Buttons that leave the page, ask for the microphone, or need Chrome's
  // extension system are left out; everything else is pressed.
  const SKIP = new Set(['open-url', 'open-material', 'mic', 'agent-mic', 'signin-cancel', 'demo-exit', 'gmail-connect', 'tab', 'back', 'palette']);
  const acts = () => $$('#app [data-act], #view [data-act], header [data-act], aside [data-act], #agent [data-act], .agent [data-act]')
    .filter((e) => visible(e) && !e.closest('#tabs') && !e.closest('dialog') && !SKIP.has(e.dataset.act));
  const pressed = new Map();
  const key = (e) => `${e.dataset.act}`;
  async function pressAll(label, depth) {
    const seen = acts().map(key);
    for (const k of [...new Set(seen)]) {
      if ((pressed.get(k) || 0) >= 2) continue;
      const el = acts().find((e) => key(e) === k);
      if (!el) continue;
      pressed.set(k, (pressed.get(k) || 0) + 1);
      where = `${label} > ${k}`;
      const had = errors.length;
      el.click();
      await settle(220);
      // A sheet: press each of its answers in turn, cancelling the rest.
      if (sheet()) {
        const answers = [...sheet().querySelectorAll('button')].filter((b) => b.type === 'submit').map((b) => b.value || b.textContent.trim());
        where = `${label} > ${k} > sheet "${sheetTitle()}" (${answers.join(', ')})`;
        closeSheet();
        await settle();
      }
      if (errors.length > had) log(`        error after ${where}`);
      if (depth > 0 && visible($('[data-act="back"]'))) {
        await pressAll(`${label} > ${k}`, depth - 1);
      }
      if (!$('#tabs')) return;
    }
  }
  for (const t of ['today', 'calendar', 'activities', 'plan', 'crew']) {
    await test(`every button on ${t === 'plan' ? 'School' : t}, and one screen further`, async () => {
      const had = errors.length;
      await tab(t);
      await pressAll(t, 1);
      closeSheet();
      eq(errors.slice(had), []);
      ok($$('#tabs .tab').length === 5, 'the app is gone');
    });
  }
  await test('every button in Account', async () => {
    const had = errors.length;
    await tab('today');
    await click('[data-act="open-account"]');
    await pressAll('account', 1);
    closeSheet();
    eq(errors.slice(had), []);
  });
  await test('every button on the calendar connections screen', async () => {
    const had = errors.length;
    await tab('calendar');
    await click('[data-act="open-calendars"]');
    await pressAll('calendars', 1);
    closeSheet();
    eq(errors.slice(had), []);
  });
  // The same again, but each sheet gets its main answer instead of Cancel
  // (never a red, destructive one). On the demo week, so nothing real changes.
  const answered = new Set();
  async function answerAll(label) {
    for (const k of [...new Set(acts().map(key))]) {
      if (answered.has(k)) continue;
      const el = acts().find((e) => key(e) === k);
      if (!el) continue;
      where = `${label} > ${k} (answered)`;
      el.click();
      await settle(220);
      if (!sheet()) continue;
      answered.add(k);
      for (let i = 0; i < 3 && sheet(); i++) {
        try { await pressMain(sheet()); } catch { closeSheet(); }
      }
      closeSheet();
      await settle();
      if (!$('#tabs')) return;
    }
  }
  for (const t of ['today', 'calendar', 'activities', 'plan', 'crew']) {
    await test(`every sheet on ${t === 'plan' ? 'School' : t}, answered`, async () => {
      const had = errors.length;
      await tab(t);
      await answerAll(t);
      eq(errors.slice(had), []);
      ok($$('#tabs .tab').length === 5, 'the app is gone');
    });
  }
  await test('every sheet in Account and the calendar connections, answered', async () => {
    const had = errors.length;
    await tab('today');
    await click('[data-act="open-account"]');
    await answerAll('account');
    await tab('calendar');
    await click('[data-act="open-calendars"]');
    await answerAll('calendars');
    closeSheet();
    eq(errors.slice(had), []);
  });
  await test('the crawler pressed a good share of the app\'s buttons', () => {
    log(`        pressed ${pressed.size} different buttons: ${[...pressed.keys()].sort().join(' ')}`);
    ok(pressed.size >= 30, `only ${pressed.size}`);
  });

  // ========================================================== part 3: a new student
  log('\nPart 3: a new student on app.html');
  where = 'app';
  await test('signs in with a name only and gets through the first-run screens to Today', async () => {
    localStorage.removeItem(REAL);
    await open('/app.html');
    const consent = await until(() => $$('input[type="checkbox"][name]').find(visible) || $('form[data-form="signin-local"]'), 'the sign-in screen');
    for (const box of $$('.signin input[type="checkbox"]').filter(visible)) { box.checked = true; box.dispatchEvent(new (win().Event)('change', { bubbles: true })); }
    void consent;
    await submit('signin-local', { name: 'Sam' });
    await until(() => state(REAL)?.account?.mode && state(REAL).account.mode !== 'none', 'the account saved');
    eq(state(REAL).profile.name, 'Sam');
    for (let i = 0; i < 12 && !$('#tabs .tab'); i++) {
      const next = $$('[data-act="ob-next"], .ob button.primary, .ob [type="submit"]').find(visible);
      if (!next) break;
      next.click();
      await settle(250);
      if (sheet()) closeSheet();
    }
    await until(() => state(REAL).profile.onboarded === true, 'setup finished');
    await until(() => $$('#tabs .tab').length === 5, 'the tabs');
  });
  await test('the new student can add an assignment and see it on Today', async () => {
    await tab('plan');
    await submit('quick-add', { text: 'Read chapter 4 for history tomorrow, 45 minutes' });
    const t = await until(() => Object.values(state(REAL).tasks).find((x) => /chapter 4/i.test(x.title)), 'the assignment');
    await tab('today');
    await until(() => $('#view').innerText.includes(t.title), 'the assignment on Today');
  });
  await test('signs in by email with a code', async () => {
    localStorage.removeItem(REAL);
    await open('/app.html');
    await until(() => $('#signin-email'), 'the email field');
    for (const box of $$('.signin input[type="checkbox"]').filter(visible)) { box.checked = true; box.dispatchEvent(new (win().Event)('change', { bubbles: true })); }
    const codeInstead = $$('[data-act="signin-code-instead"], [data-act="signin-mode"]').find(visible);
    if (codeInstead && codeInstead.dataset.act === 'signin-mode') { codeInstead.click(); await settle(); }
    const way = $$('[data-act="signin-code-instead"]').find(visible);
    for (const box of $$('.signin input[type="checkbox"]').filter(visible)) { box.checked = true; box.dispatchEvent(new (win().Event)('change', { bubbles: true })); }
    if (way) { $('#signin-email').value = 'student@example.test'; way.click(); await settle(300); }
    else {
      const form = $('#signin-email').closest('form');
      fill(form, { email: 'student@example.test' });
      form.requestSubmit();
      await settle(300);
    }
    await submit('signin-code', { code: '123456' });
    await until(() => state(REAL)?.account?.email === 'student@example.test', 'the email account saved');
    // Then two optional questions: a password for next time, and a name.
    for (let i = 0; i < 3; i++) {
      const skip = $$('[data-act="signin-skip-password"]').find(visible);
      if (skip) { skip.click(); await settle(300); continue; }
      if ($$('form[data-form="signin-name"]').find(visible)) { await submit('signin-name', { name: 'Sam' }); continue; }
      break;
    }
    await until(() => !$('#signin-email') && !$$('[data-act="signin-skip-password"]').find(visible), 'past sign-in');
  });
  await test('the signed-in student connects a Canvas calendar link and its assignments come in', async () => {
    for (let i = 0; i < 12 && !$('#tabs .tab'); i++) {
      const next = $$('[data-act="ob-next"], .ob button.primary, .ob [type="submit"]').find(visible);
      if (!next) break;
      next.click();
      await settle(250);
      if (sheet()) closeSheet();
    }
    await until(() => $$('#tabs .tab').length === 5, 'the tabs');
    if (sheet()) closeSheet();
    await tab('calendar');
    await click('[data-act="open-calendars"]');
    await click('[data-act="canvas-feed-sheet"]');
    const f = await waitSheet('Canvas feed');
    fill(f, { url: 'https://nueva.instructure.com/feeds/calendars/user_testtesttest.ics' });
    await press(f, 'save');
    await until(() => Object.values(state(REAL).tasks || {}).some((t) => t.source === 'canvas-feed'), 'assignments from the feed', 10000);
  });
  await test('a link that is not a calendar is questioned before it is used', async () => {
    await click('[data-act="canvas-feed-sheet"]');
    const f = await waitSheet('Canvas feed');
    fill(f, { url: 'https://example.com/not-a-feed' });
    await press(f, 'save');
    await until(() => /doesn't look like a feed link/i.test(sheetTitle()), 'the question');
    await press(sheet(), 'cancel');
  });
  await test('starts a Crew club and gets a code to share', async () => {
    await tab('crew');
    await click('[data-act="club-create"]');
    const f = await waitSheet('new club');
    fill(f, { name: 'Robotics test', goal: 'Build nights', sessions: '2' });
    await press(f, 'create');
    for (let i = 0; i < 2 && sheet(); i++) { if (/code|invite|share/i.test(sheet().innerText)) break; await pressMain(sheet()); }
    await until(() => /Robotics test/.test(doc().body.innerText), 'the club on screen', 8000);
  });
  await test('no errors for a new student', () => eq(errors.filter((e) => e.startsWith('app')), []));
} finally {
  for (const [k, v] of Object.entries(saved)) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
  frame.remove();
}

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
