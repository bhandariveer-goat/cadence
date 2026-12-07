// End-to-end tests: the real app (demo.html, with its own saved week) in a
// frame, driven the way a person drives it, by clicking. Nothing is stubbed.
//
// The adversarial part puts markup in every piece of text a person or another
// service can set (assignment and course names, activities, calendar events,
// the student's name) and checks that every tab shows it as text: no element
// from that text ever appears on the page. The page's security policy would
// also stop a script from running, so the check is for the element itself,
// which is the bug whether or not anything runs.
//
// The test leaves the demo's saved week as it found it.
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
async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = check(); if (v) return v; } catch { /* not there yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const KEY = 'cadence.demo.v1';
const saved = localStorage.getItem(KEY);
const frame = document.createElement('iframe');
frame.style.cssText = 'width:1200px;height:820px;border:1px solid #ccc;display:block;margin-top:12px';
document.body.append(frame);
const errors = [];
const doc = () => frame.contentDocument;
async function open(path) {
  frame.src = 'about:blank';
  await sleep(30);
  await new Promise((r) => { frame.onload = r; frame.src = path; });
  const w = frame.contentWindow;
  w.addEventListener('error', (e) => errors.push(`${path}: ${e.message}`));
  w.addEventListener('unhandledrejection', (e) => errors.push(`${path}: ${e.reason?.message || e.reason}`));
}
const tabs = () => [...doc().querySelectorAll('#tabs .tab')];
const settle = async () => { await sleep(150); await new Promise((r) => frame.contentWindow.requestAnimationFrame(() => r())); };

try {
  log('The demo app, clicked through (demo.html)');
  await test('opens on a seeded week with five tabs', async () => {
    localStorage.removeItem(KEY);
    await open('/demo.html');
    await until(() => tabs().length === 5, 'the tabs');
    eq(tabs().map((t) => t.innerText.trim()), ['Today', 'Calendar', 'Activities', 'School', 'Crew']);
    const st = JSON.parse(localStorage.getItem(KEY));
    ok(Object.keys(st.tasks || {}).length > 0, 'no demo assignments');
  });
  await test('every tab opens and shows something', async () => {
    for (const t of tabs().map((x) => x.dataset.tab)) {
      doc().querySelector(`#tabs .tab[data-tab="${t}"]`).click();
      await settle();
      const cur = doc().querySelector('#tabs .tab[aria-current="page"]');
      eq(cur?.dataset.tab, t, 'the tab marked current');
      const main = doc().querySelector('main') || doc().body;
      ok(main.innerText.trim().length > 40, `the ${t} tab is empty`);
    }
  });
  await test('no errors while clicking through', () => eq(errors, []));

  log('\nHostile text in every field');
  const PAYLOAD = '<img src="/x.png" data-xss="1" onerror="parent.__xss=1">"><svg data-xss="1" onload="parent.__xss=1"></svg>\'><b data-xss="1">';
  await test('markup in assignments, courses, activities, events and the name is shown as text on every tab', async () => {
    const st = JSON.parse(localStorage.getItem(KEY));
    for (const t of Object.values(st.tasks)) { t.title = `${PAYLOAD} ${t.title}`; t.courseName = PAYLOAD; t.description = PAYLOAD; }
    for (const c of st.commitments) c.title = `${PAYLOAD} ${c.title}`;
    for (const b of st.busy || []) { b.title = PAYLOAD; b.location = PAYLOAD; }
    for (const c of st.courses || []) c.name = PAYLOAD;
    for (const a of st.activities || []) a.title = PAYLOAD;
    st.profile.name = PAYLOAD;
    st.account.name = PAYLOAD;
    localStorage.setItem(KEY, JSON.stringify(st));
    errors.length = 0;
    await open('/demo.html');
    await until(() => tabs().length === 5, 'the tabs');
    let shown = 0;
    for (const t of tabs().map((x) => x.dataset.tab)) {
      doc().querySelector(`#tabs .tab[data-tab="${t}"]`).click();
      await settle();
      const injected = doc().querySelectorAll('[data-xss]');
      eq(injected.length, 0, `elements made from text on the ${t} tab`);
      if (doc().body.innerText.includes('<img src="/x.png"')) shown++;
    }
    ok(shown > 0, 'the hostile text was never shown, so this proved nothing');
    eq(frame.contentWindow.__xss, undefined, 'a script ran');
    eq(window.__xss, undefined, 'a script ran');
  });
  await test('Regression: an id with a quote in it (a calendar feed\'s event UID) is kept inside its attribute', async () => {
    // A Canvas feed event with no assignment number becomes a task whose id
    // carries the event's UID. A quote in it used to end the data-id
    // attribute early, and the rest became elements on the School tab.
    const st = JSON.parse(localStorage.getItem(KEY));
    const id = 'feed_ics_x"><b data-xss="1">PWN</b><i q="_1796922000000';
    const first = Object.values(st.tasks)[0];
    st.tasks[id] = { ...first, id, title: 'A quoted id', status: 'todo', due: new Date(Date.now() + 2 * 864e5).toISOString() };
    for (const s of st.plan?.sessions || []) if (s.taskId === first.id) s.taskId = id;
    localStorage.setItem(KEY, JSON.stringify(st));
    await open('/demo.html');
    await until(() => tabs().length === 5, 'the tabs');
    let found = false;
    for (const t of tabs().map((x) => x.dataset.tab)) {
      doc().querySelector(`#tabs .tab[data-tab="${t}"]`).click();
      await settle();
      eq(doc().querySelectorAll('[data-xss]').length, 0, `elements made from the id on the ${t} tab`);
      if ([...doc().querySelectorAll('[data-id]')].some((el) => el.dataset.id === id)) found = true;
    }
    ok(found, 'no control carried the id exactly, so its handler could not find the task');
  });
  await test('the same text in an opened assignment and in search', async () => {
    doc().querySelector('#tabs .tab[data-tab="today"]').click();
    await settle();
    const item = doc().querySelector('[data-act="open-task"], [data-act="open"], .task [data-id]');
    if (item) { item.click(); await settle(); eq(doc().querySelectorAll('[data-xss]').length, 0, 'in the opened assignment'); }
    const key = new frame.contentWindow.KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true });
    doc().dispatchEvent(key);
    await settle();
    const box = doc().querySelector('input[type="search"], .palette input');
    if (box) {
      box.value = 'img';
      box.dispatchEvent(new frame.contentWindow.Event('input', { bubbles: true }));
      await settle();
    }
    eq(doc().querySelectorAll('[data-xss]').length, 0, 'in search');
  });
  await test('no errors with hostile text', () => eq(errors, []));

  log('\nThe homepage (index.html)');
  await test('loads with the live example and its demo frame, and no errors', async () => {
    errors.length = 0;
    await open('/index.html');
    await until(() => doc().querySelector('#example'), 'the example');
    ok(doc().querySelector('#activities iframe'), 'the demo frame');
    await sleep(500);
    eq(errors, []);
  });
  await test('pressing a change in the example replans the week', async () => {
    const week = () => doc().querySelector('#example').innerText;
    const before = week();
    const change = [...doc().querySelectorAll('#example button')].find((b) => /cancel|change|move|sick|add/i.test(b.innerText));
    ok(change, 'no change button in the example');
    change.click();
    await sleep(600);
    ok(week() !== before, 'the week did not change');
    eq(errors, []);
  });
} finally {
  if (saved == null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, saved);
  frame.remove();
}

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
