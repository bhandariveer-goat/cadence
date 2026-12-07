// Runs scripts/reader_test.mjs in a browser, so scripts/coverage.py can see
// which lines it reaches. The cases are written for the JavaScriptCore shell,
// whose print() writes a line; here it writes into the page.
const out = document.getElementById('out');
out.textContent = '';
const log = console.log.bind(console);
window.print = (s) => { out.textContent += `${s}\n`; log(s); };
const real = globalThis.console;
try {
  await import('./reader_test.mjs');
  document.title = 'PASS reader';
} catch (e) {
  out.textContent += `${e?.message || e}\n`;
  document.title = 'FAIL reader';
} finally {
  globalThis.console = real;
}
