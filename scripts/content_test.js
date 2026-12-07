// Tests for the script Cadence adds to Canvas pages (src/content/content.js):
// the launcher button, the panel frame, and the bridge that makes Canvas API
// requests for the panel with the student's Canvas login.
//
// That bridge is the most sensitive code in the extension, so most of these
// are adversarial: messages from the Canvas page itself, from a frame that
// was sent to another site, and requests aimed at another site, at a page
// that is not the API, or with a method that changes or deletes things.
//
// The script runs here as it does on Canvas, as a plain script on the page.
// The panel is a stand-in page (ext_panel_stub.html) that sends what it is
// told to and keeps what comes back.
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
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// ------------------------------------------------------------ Chrome and Canvas, stood in
const PANEL = `${location.origin}/scripts/ext_panel_stub.html`;
const onMessage = [];
window.chrome = { runtime: { id: 'testextension', getURL: (p) => (p === 'src/panel/panel.html' ? PANEL : `${location.origin}/${p}`), onMessage: { addListener: (f) => onMessage.push(f) } } };
const api = [];
let reply = () => new Response('while(1);[{"id":"1","name":"Biology"}]', { headers: { Link: '<https://x/api/v1/courses?page=2>; rel="next"' } });
window.fetch = async (url, init = {}) => { api.push({ url: String(url), ...init, headers: { ...(init.headers || {}) } }); return reply(); };
document.cookie = '_csrf_token=abc%2B1%3D; path=/';
const load = () => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = '/src/content/content.js';
  s.onload = resolve; s.onerror = reject;
  document.head.append(s);
});
await load();
const launcher = () => document.getElementById('cadence-launcher');
const frame = () => document.getElementById('cadence-frame');
const panel = () => frame().contentWindow;
let next = 0;
/** Sends a message from the panel and waits for the answer of `type`. */
async function fromPanel(msg, type) {
  const id = `m${++next}`;
  panel().send({ ...msg, id });
  if (!type) return null;
  const got = await until(() => panel().got.find((m) => m.data?.type === type && m.data?.id === id), type);
  return got;
}

// ------------------------------------------------------------ the launcher
log('The launcher and the panel');
await test('adds one launcher button, even if the script runs twice', async () => {
  ok(launcher(), 'no launcher');
  eq(launcher().getAttribute('aria-label'), 'Open Cadence planner');
  await load();
  eq(document.querySelectorAll('#cadence-launcher').length, 1);
});
await test('makes no Canvas request before the panel is opened, whoever asks', async () => {
  window.postMessage({ type: 'cadence:canvas', id: 'page', req: { path: '/api/v1/users/self' } }, '*');
  await sleep(100);
  eq(api, []);
  ok(!frame(), 'the panel was built without a click');
});
await test('a click opens the panel: Cadence\'s page in a frame, with only the permissions it needs', async () => {
  launcher().click();
  await until(() => frame() && panel()?.send, 'the panel');
  eq(frame().src, `${PANEL}?host=${encodeURIComponent(location.origin)}`);
  eq(frame().getAttribute('allow'), 'microphone; clipboard-write; language-model');
  ok(document.getElementById('cadence-host').classList.contains('cadence-open'), 'not open');
  ok(launcher().classList.contains('cadence-hidden'), 'the launcher still shows');
});
await test('the panel can close itself', async () => {
  await fromPanel({ type: 'cadence:close' });
  await until(() => !document.getElementById('cadence-host').classList.contains('cadence-open'), 'closing');
  ok(!launcher().classList.contains('cadence-hidden'), 'the launcher is hidden');
});
await test('the toolbar button opens it again', async () => {
  onMessage.forEach((f) => f({ type: 'cadence:open' }));
  ok(document.getElementById('cadence-host').classList.contains('cadence-open'), 'not open');
  onMessage.forEach((f) => f({ type: 'something-else' }));
  ok(document.getElementById('cadence-host').classList.contains('cadence-open'), 'closed by another message');
});
await test('the badge shows a count, and hides at zero', async () => {
  await fromPanel({ type: 'cadence:badge', count: 3 });
  const badge = await until(() => (document.getElementById('cadence-badge').textContent === '3' ? document.getElementById('cadence-badge') : null), 'the badge');
  eq(badge.hidden, false);
  await fromPanel({ type: 'cadence:badge', count: 0 });
  await until(() => document.getElementById('cadence-badge').hidden, 'hiding');
  await fromPanel({ type: 'cadence:badge', count: '<img src=x data-xss=1>' });
  await sleep(50);
  eq(document.querySelectorAll('[data-xss]').length, 0, 'markup in the badge');
});
await test('tells the panel which page it is on', async () => {
  const got = await fromPanel({ type: 'cadence:context' }, 'cadence:context:res');
  eq(got.data.context.origin, location.origin);
  eq(got.data.context.courseId, null);
  eq(got.data.context.pageTitle, document.title);
});

// ------------------------------------------------------------ the Canvas bridge
log('\nCanvas requests for the panel');
await test('reads the Canvas API as the student, and undoes Canvas\'s while(1); guard', async () => {
  api.length = 0;
  const got = await fromPanel({ type: 'cadence:canvas', req: { path: '/api/v1/courses?per_page=50' } }, 'cadence:canvas:res');
  eq(api.map((c) => [c.url, c.method, c.credentials]), [[`${location.origin}/api/v1/courses?per_page=50`, 'GET', 'same-origin']]);
  eq(api[0].headers['X-CSRF-Token'], undefined, 'a token on a read');
  eq(got.data.payload.data, [{ id: '1', name: 'Biology' }]);
  eq(got.data.payload.link, '<https://x/api/v1/courses?page=2>; rel="next"');
  eq(got.origin, location.origin, 'answers come from the page');
});
await test('creating something sends Canvas\'s CSRF token, read from its cookie', async () => {
  api.length = 0;
  await fromPanel({ type: 'cadence:canvas', req: { path: '/api/v1/courses/1/assignments', method: 'POST', body: { assignment: { name: 'Essay' } } } }, 'cadence:canvas:res');
  eq(api[0].method, 'POST');
  eq(api[0].headers['X-CSRF-Token'], 'abc+1=');
  eq(api[0].headers['Content-Type'], 'application/json');
  eq(JSON.parse(api[0].body), { assignment: { name: 'Essay' } });
});
await test('an answer that is not JSON comes back as a short message', async () => {
  reply = () => new Response(`<html>${'x'.repeat(500)}</html>`, { status: 500 });
  const got = await fromPanel({ type: 'cadence:canvas', req: { path: '/api/v1/courses' } }, 'cadence:canvas:res');
  eq([got.data.payload.ok, got.data.payload.status], [false, 500]);
  ok(got.data.payload.data.message.length <= 200, 'message too long');
  reply = () => new Response('[]');
});
for (const [what, req] of [
  ['another site', { path: 'https://evil.example/api/v1/users/self' }],
  ['another site, written without https:', { path: '//evil.example/api/v1/users/self' }],
  ['a Canvas page that is not the API', { path: '/login' }],
  ['a path that climbs out of the API', { path: '/api/v1/../../profile/settings' }],
  ['a path that only starts like the API', { path: '/api/v10/x' }],
  ['a delete', { path: '/api/v1/courses/1', method: 'DELETE' }],
  ['a change (PUT)', { path: '/api/v1/users/self', method: 'PUT' }],
  ['a change (PATCH)', { path: '/api/v1/users/self', method: 'PATCH' }],
  ['a lower-case method', { path: '/api/v1/courses', method: 'delete' }],
  ['a javascript: address', { path: 'javascript:alert(1)' }],
  ['no path', {}],
  ['a path that is a number', { path: 42 }]
]) {
  await test(`refuses ${what}, without sending anything`, async () => {
    api.length = 0;
    const got = await fromPanel({ type: 'cadence:canvas', req }, 'cadence:canvas:res');
    eq(got.data.payload.ok, false);
    eq(api, []);
  });
}
await test('ignores the Canvas page itself, even with the panel open', async () => {
  api.length = 0;
  window.postMessage({ type: 'cadence:canvas', id: 'page', req: { path: '/api/v1/users/self' } }, '*');
  window.postMessage({ type: 'cadence:close' }, '*');
  await sleep(100);
  eq(api, []);
  ok(document.getElementById('cadence-host').classList.contains('cadence-open'), 'the page closed the panel');
});
await test('ignores another frame on the page from the same site', async () => {
  api.length = 0;
  const other = document.createElement('iframe');
  await new Promise((r) => { other.onload = r; other.src = `${PANEL}?other=1`; document.body.append(other); });
  other.contentWindow.send({ type: 'cadence:canvas', id: 'other', req: { path: '/api/v1/users/self' } });
  await sleep(150);
  eq(api, []);
  other.remove();
});
await test('Regression: an answer still on its way is not delivered once the frame has been sent to another site', async () => {
  // The panel asks; before Canvas answers, the page sends the panel's frame
  // to another site. The student's Canvas data must not reach that site.
  const usual = reply;
  let release = null;
  reply = () => new Promise((r) => { release = () => r(new Response('[{"id":"1","name":"Biology"}]')); });
  const relayed = [];
  const relay = (e) => { if (e.data && typeof e.data === 'object' && 'relayed' in e.data) relayed.push(e.data.relayed); };
  window.addEventListener('message', relay);
  try {
    panel().send({ type: 'cadence:canvas', id: 'in-flight', req: { path: '/api/v1/courses' } });
    await until(() => release, 'the request to Canvas');
    const elsewhere = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
    await new Promise((r) => { frame().onload = r; frame().src = `${location.protocol}//${elsewhere}:${location.port}/scripts/ext_panel_stub.html?relay=1`; });
    release();
    await sleep(200);
    // The other site does hear what is sent to it (without this the test proves nothing).
    frame().contentWindow.postMessage({ type: 'ping' }, '*');
    await until(() => relayed.some((m) => m?.type === 'ping'), 'the other site to pass a message on');
    eq(relayed.filter((m) => m?.type === 'cadence:canvas:res'), [], 'Canvas data delivered to another site');
  } finally {
    window.removeEventListener('message', relay);
    reply = usual;
  }
});
await test('ignores the panel\'s frame once it has been sent to another site', async () => {
  // localhost and 127.0.0.1 are different origins, so the frame below is the
  // panel's own frame showing a page from another site, which sends a request
  // as soon as it loads.
  api.length = 0;
  let arrived = false;
  const seen = (e) => { if (e.data?.id === 'hijack') arrived = true; };
  window.addEventListener('message', seen);
  const elsewhere = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  const msg = encodeURIComponent(JSON.stringify({ type: 'cadence:canvas', id: 'hijack', req: { path: '/api/v1/users/self' } }));
  await new Promise((r) => { frame().onload = r; frame().src = `${location.protocol}//${elsewhere}:${location.port}/scripts/ext_panel_stub.html?send=${msg}`; });
  await until(() => arrived, 'the message from the other site (without it this test proves nothing)');
  await sleep(100);
  window.removeEventListener('message', seen);
  eq(api, []);
});
await test('ignores messages that are not objects', async () => {
  for (const m of [null, 'cadence:close', 42, ['cadence:close']]) window.postMessage(m, '*');
  await sleep(50);
  eq(api, []);
});

log('\nRequests over Chrome\'s own messaging');
// What the panel uses inside the extension: chrome.tabs.sendMessage to this
// tab. A script on the Canvas page can neither see these nor answer them.
const viaChrome = (msg, sender) => new Promise((resolve) => {
  let answered = false;
  const back = onMessage.map((f) => f(msg, sender, (r) => { answered = true; resolve(r); }));
  setTimeout(() => { if (!answered) resolve('no answer'); }, back.includes(true) ? 2000 : 50);
});
const PANEL_SENDER = { id: 'testextension', url: `${PANEL}?host=${encodeURIComponent(location.origin)}` };
await test('Regression: the panel\'s requests over Chrome\'s messaging are answered from Canvas', async () => {
  api.length = 0;
  const got = await viaChrome({ type: 'cadence:canvas', req: { path: '/api/v1/users/self' } }, PANEL_SENDER);
  eq([got.payload.ok, got.payload.status, api.map((r) => [new URL(r.url).pathname, r.credentials])], [true, 200, [['/api/v1/users/self', 'same-origin']]]);
  const ctx = await viaChrome({ type: 'cadence:context' }, PANEL_SENDER);
  eq(ctx.context.origin, location.origin);
  // The same limits as before: only the API, only on this site.
  eq((await viaChrome({ type: 'cadence:canvas', req: { path: 'https://evil.example/api/v1/x' } }, PANEL_SENDER)).payload.ok, false);
});
await test('Regression: over Chrome\'s messaging, only Cadence\'s own panel page is answered', async () => {
  api.length = 0;
  const req = { type: 'cadence:canvas', req: { path: '/api/v1/users/self' } };
  eq(await viaChrome(req, { id: 'another-extension', url: PANEL_SENDER.url }), 'no answer');
  eq(await viaChrome(req, { id: 'testextension', url: `${location.origin}/scripts/other_page.html` }), 'no answer');
  eq(await viaChrome(req, { id: 'testextension' }), 'no answer');
  eq(api, []);
});

const failed = results.filter((r) => !r.ok);
log(`\n${results.length - failed.length} of ${results.length} passed`);
document.title = failed.length ? `FAIL ${failed.length} of ${results.length}` : `PASS ${results.length}`;
window.__results = results;
