// Tests for how the panel asks the Canvas page for things inside the
// extension (src/panel/core.js, the bridge). Window messages could be read
// and answered by any script on the Canvas page, so in the extension every
// request goes over Chrome's own tab messaging (chrome.tabs.sendMessage, to
// this tab's page only), and window messages are not used or believed.
// The page's script is stood in for by bridge_test_chrome.js. Cases marked
// "Regression" failed before the fix that came with them.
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

const core = await import('/src/panel/core.js');
const canvas = await import('/src/lib/canvas.js');
const posted = [];
window.addEventListener('message', (e) => { if (e.data?.type) posted.push(e.data.type); });

log('Asking Canvas from inside the extension (src/panel/core.js)');
await test('Regression: inside the extension, requests to Canvas go over Chrome\'s tab messaging, not window messages', async () => {
  eq(core.EXTENSION_BRIDGE, true, 'the panel did not take the stand-in for the extension');
  window.bridge.answer = (msg) => ({ payload: { ok: true, status: 200, data: [{ id: 9, name: 'Biology', enrollments: [{ type: 'StudentEnrollment' }] }], link: '' } });
  const courses = await canvas.listCourses();
  eq(courses.map((c) => c.name), ['Biology']);
  const s = window.bridge.sent.at(-1);
  eq([s.tabId, s.msg.type, s.msg.req.path.split('?')[0], s.opts], [7, 'cadence:canvas', '/api/v1/courses', { frameId: 0 }]);
  await new Promise((r) => setTimeout(r, 50));
  eq(posted.filter((t) => t.startsWith('cadence:canvas')), [], 'a request or answer went by window message');
});
await test('an answer that is missing or not Canvas\'s shape is a failure, not data', async () => {
  for (const answer of [() => undefined, () => ({ payload: 'junk' }), () => { throw new Error('Could not establish connection.'); }]) {
    window.bridge.answer = answer;
    const err = await canvas.listCourses().then(() => 'answered', (e) => e.message);
    eq(err, 'Canvas did not respond.');
  }
});
await test('Regression: a window message that looks like Canvas\'s answer is not believed', async () => {
  // A script on the page sends answers before the real one comes; the real one says nothing.
  window.bridge.answer = () => new Promise((r) => setTimeout(() => r({ payload: { ok: true, status: 200, data: [], link: '' } }), 80));
  const asking = canvas.listCourses();
  const id = window.bridge.sent.at(-1)?.msg?.id;
  for (const fake of [{ type: 'cadence:canvas:res', id, payload: { ok: true, status: 200, data: [{ id: 666, name: 'FAKE' }] } }]) window.postMessage(fake, '*');
  eq((await asking).map((c) => c.name), []);
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
