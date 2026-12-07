// A stand-in for Cadence's panel, for scripts/content_test.js: it keeps every
// message the Canvas page script sends it, and sends what it is told to.
// With ?send=<json> it sends that message as soon as it loads. With ?relay=1
// it passes every message it gets on to the page that holds it (from another
// site, where the test cannot read what it kept). Test-only.
window.got = [];
window.addEventListener('message', (e) => window.got.push({ data: e.data, origin: e.origin }));
if (new URLSearchParams(location.search).has('relay')) window.addEventListener('message', (e) => window.parent.postMessage({ relayed: e.data }, '*'));
window.send = (m) => window.parent.postMessage(m, '*');
const first = new URLSearchParams(location.search).get('send');
if (first) window.parent.postMessage(JSON.parse(first), '*');
