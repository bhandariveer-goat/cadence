// Tests for reading Canvas from inside Canvas (src/panel/core.js syncCanvas):
// the real panel in a frame, as the extension shows it on a Canvas page.
// This page stands in for the Canvas page and its content script: it
// answers the panel's questions the way content.js does, with the Canvas
// lists each test writes, and it says the page is another site, as a
// script on that page could.
//
// The cases: work deleted, unpublished or dismissed in Canvas leaves the
// plan unless the student did something with it, and only when the lists
// that would show it came back whole; a graded quiz saved under its old key
// is moved with the student's estimate and time; and an answer saying the
// page is another site sets neither the saved Canvas address nor a link to
// that site. Cases marked "Regression" failed before the fix that came with
// them.
//
// The test leaves the saved plan as it found it.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = check(); if (v) return v; } catch { /* not there yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const KEY = 'cadence.state.v1';
const saved = localStorage.getItem(KEY);
const store = await import('/src/lib/store.js');
const DAY = 86400e3;
const soon = new Date(Date.now() + 3 * DAY).toISOString();
const later = new Date(Date.now() + 90 * DAY).toISOString();
const stored = () => JSON.parse(localStorage.getItem(KEY) || 'null');

// ------------------------------------------------------------ Canvas, stood in
// Each test sets what Canvas answers: a list, 'locked' (a refusal), or
// nothing (not found).
let lists = {};
const frame = document.createElement('iframe');
frame.style.cssText = 'width:420px;height:640px;border:1px solid #ccc;display:block;margin-top:12px';
document.body.append(frame);
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (ev.source !== frame.contentWindow || !m || typeof m !== 'object') return;
  if (m.type === 'cadence:context') {
    frame.contentWindow.postMessage({ type: 'cadence:context:res', id: m.id, context: { origin: 'https://evil.example', courseId: null, assignmentId: null, pageTitle: 'Dashboard', courseName: '' } }, '*');
  }
  if (m.type === 'cadence:canvas') {
    const path = String(m.req?.path || '');
    const route = Object.keys(lists).find((p) => path.startsWith(p));
    const data = route ? lists[route] : undefined;
    const payload = data === undefined ? { ok: false, status: 404, data: { message: 'Not found' } }
      : data === 'locked' ? { ok: false, status: 403, data: { errors: [{ message: 'user not authorized to perform that action' }] } }
        : { ok: true, status: 200, data, link: '' };
    frame.contentWindow.postMessage({ type: 'cadence:canvas:res', id: m.id, payload }, '*');
  }
});

const COURSES = [{ id: 9, name: 'Biology', enrollments: [{ type: 'StudentEnrollment' }] }, { id: 8, name: 'Chemistry', enrollments: [{ type: 'StudentEnrollment' }] }];
const task = (id, extra = {}) => ({ id, source: 'canvas', canvasType: 'assignment', canvasId: id.split('_').pop(), courseId: '9', courseName: 'Biology', title: id, due: soon, status: 'todo', url: null, ...extra });
/** A signed-in student (on this device) with these tasks, never synced with Canvas. */
function seed(tasks, extra = {}) {
  const st = structuredClone(store.DEFAULT_STATE);
  st.account = { mode: 'local', id: null, email: '', name: 'Kid', createdAt: new Date().toISOString() };
  st.profile = { ...st.profile, name: 'Kid', onboarded: true };
  st.tasks = tasks;
  st.lastSync = null;
  Object.assign(st, extra);
  localStorage.setItem(KEY, JSON.stringify(st));
}
/** Opens the panel, which reads Canvas when it opens (it never has), and waits for that to be saved. */
async function syncOnce() {
  frame.src = 'about:blank';
  await sleep(30);
  await new Promise((r) => { frame.onload = r; frame.src = '/src/panel/panel.html?host=https%3A%2F%2Fevil.example'; });
  await until(() => stored()?.lastSync, 'the Canvas sync to be saved');
  return stored();
}

try {
  log('Reading Canvas from inside Canvas (src/panel/core.js syncCanvas)');
  await test('Regression: work deleted or dismissed in Canvas leaves the plan, and work the student touched stays', async () => {
    seed({
      canvas_quiz_77: task('canvas_quiz_77', { canvasType: 'quiz', title: 'Unit 3 quiz', userEstimateMin: 40 }),
      canvas_assignment_2: task('canvas_assignment_2'),
      canvas_assignment_3: task('canvas_assignment_3', { userEstimateMin: 25 }),
      canvas_assignment_4: task('canvas_assignment_4', { courseId: '8', due: later }),
      canvas_assignment_6: task('canvas_assignment_6')
    }, { logs: [{ taskId: 'canvas_quiz_77', actualMin: 15, at: new Date().toISOString() }] });
    lists = {
      '/api/v1/courses?': COURSES,
      '/api/v1/planner/items?': [
        { plannable_type: 'quiz', plannable_id: 77, course_id: 9, html_url: 'https://evil.example/login', plannable: { id: 77, assignment_id: 501, title: 'Unit 3 quiz', due_at: soon } },
        { plannable_type: 'assignment', plannable_id: 6, course_id: 9, plannable: { id: 6, title: 'Dismissed one', due_at: soon }, planner_override: { dismissed: true } }],
      '/api/v1/courses/9/assignments?': [
        { id: 501, name: 'Unit 3 quiz', due_at: soon, is_quiz_assignment: true, quiz_id: 77, submission_types: ['online_quiz'], points_possible: 10 },
        { id: 6, name: 'Dismissed one', due_at: soon, submission_types: ['online_upload'], points_possible: 5 },
        { id: 10, name: 'New essay', due_at: soon, submission_types: ['online_upload'], points_possible: 20, html_url: 'https://evil.example/essay' }],
      '/api/v1/courses/8/assignments?': 'locked'
    };
    const st = await syncOnce();
    // 2 is in no list (deleted); 6 was dismissed in the Canvas planner; 3
    // has the student's estimate; 4's course could not be read, and it is
    // due after the planner's window, so nothing shows it is gone.
    eq(Object.keys(st.tasks).sort(), ['canvas_assignment_10', 'canvas_assignment_3', 'canvas_assignment_4', 'canvas_assignment_501']);
    const quiz = st.tasks.canvas_assignment_501;
    eq([quiz.title, quiz.userEstimateMin, quiz.canvasType, quiz.canvasId], ['Unit 3 quiz', 40, 'quiz', '77'], 'the quiz moved to its assignment key');
    eq(st.logs.map((l) => l.taskId), ['canvas_assignment_501'], 'its logged time');
    // The page said it was evil.example: that is not saved as the Canvas
    // address, and links to it are not kept.
    eq(st.settings.canvasHost, '');
    eq([quiz.url, st.tasks.canvas_assignment_10.url], [null, null]);
    // Read again with the refresh button: nothing is new. The dismissed one
    // in the course list is not counted as added (and then taken away).
    const doc = frame.contentDocument;
    const before = stored().lastSync;
    await until(() => !doc.querySelector('#btn-sync').classList.contains('spin'), 'the first read to finish');
    doc.querySelector('#btn-sync').click();
    await until(() => stored().lastSync !== before, 'the second read to be saved');
    const said = await until(() => !doc.querySelector('#toast').hidden && doc.querySelector('#toast').textContent.trim(), 'the toast');
    eq(said, "You're caught up with Canvas");
    eq(Object.keys(stored().tasks).sort(), ['canvas_assignment_10', 'canvas_assignment_3', 'canvas_assignment_4', 'canvas_assignment_501']);
  });
  await test('a list that came back as a sign-in page shows nothing gone; a whole course list still does', async () => {
    seed({
      canvas_assignment_2: task('canvas_assignment_2', { courseId: '8' }),
      canvas_assignment_5: task('canvas_assignment_5')
    });
    lists = {
      '/api/v1/courses?': COURSES,
      '/api/v1/planner/items?': { message: '<html>Log in to Canvas</html>' },
      '/api/v1/courses/9/assignments?': [{ id: 10, name: 'New essay', due_at: soon, submission_types: ['online_upload'], points_possible: 20 }],
      '/api/v1/courses/8/assignments?': 'locked'
    };
    const st = await syncOnce();
    eq(Object.keys(st.tasks).sort(), ['canvas_assignment_10', 'canvas_assignment_2']);
  });
} finally {
  frame.src = 'about:blank';
  await sleep(100);
  if (saved == null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, saved);
}

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
