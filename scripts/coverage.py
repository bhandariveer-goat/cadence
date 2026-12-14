#!/usr/bin/env python3
"""Code coverage: which lines of Cadence's JavaScript the tests actually run.

    python3 scripts/coverage.py          # run the tests, print the table, write COVERAGE.md
    python3 scripts/coverage.py --check  # run the tests only (the git pre-commit hook does this)
    python3 scripts/coverage.py logic    # only the test pages whose names contain "logic"

It starts the local server in --mock mode, opens each test page in headless
Chrome, and asks Chrome's own profiler (the DevTools protocol) which code ran.
Needs Google Chrome and Python; no Node and nothing to install.

A line counts if it holds code (blank lines and comment lines do not). It is
covered if any part of it ran in any test. Every .js and .mjs file under src
and netlify/functions is counted, including files no test loads (0%).
src/config.js is left out: it is settings, and the mock server rewrites it.
"""
import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
TESTS = ['reader_test.html', 'logic_test.html', 'planner_test.html', 'assistant_test.html', 'mail_events_test.html', 'mail_core_test.html', 'sync_test.html', 'accounts_test.html', 'canvas_sync_test.html', 'bridge_test.html', 'mail_bridge_test.html',
         'units_test.html', 'views_test.html', 'metrics_test.html', 'server_test.html', 'worker_test.html', 'content_test.html', 'e2e_test.html', 'flows_test.html']
SKIP = {'src/config.js'}


class Browser:
    """A very small DevTools protocol client over a websocket."""

    def __init__(self, url):
        u = urlsplit(url)
        self.sock = socket.create_connection((u.hostname, u.port), timeout=120)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f'GET {u.path} HTTP/1.1\r\nHost: {u.netloc}\r\nUpgrade: websocket\r\n'
                           f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        self.buf = b''
        while b'\r\n\r\n' not in self.buf:
            self.buf += self.sock.recv(65536)
        self.buf = self.buf.split(b'\r\n\r\n', 1)[1]
        self.n = 0

    def _read(self, n):
        while len(self.buf) < n:
            got = self.sock.recv(1 << 20)
            if not got:
                raise ConnectionError('Chrome closed the connection')
            self.buf += got
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _message(self):
        data = b''
        while True:
            first, second = self._read(2)
            size = second & 127
            if size == 126:
                size = struct.unpack('>H', self._read(2))[0]
            elif size == 127:
                size = struct.unpack('>Q', self._read(8))[0]
            payload = self._read(size)
            if first & 15 in (0, 1):
                data += payload
                if first & 128:
                    return json.loads(data)

    def call(self, method, params=None, session=None):
        self.n += 1
        msg = {'id': self.n, 'method': method, 'params': params or {}}
        if session:
            msg['sessionId'] = session
        body = json.dumps(msg).encode()
        mask = os.urandom(4)
        size = len(body)
        head = bytes([0x81]) + (bytes([128 | size]) if size < 126 else
                                bytes([128 | 126]) + struct.pack('>H', size) if size < 65536 else
                                bytes([128 | 127]) + struct.pack('>Q', size))
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(body)))
        while True:
            reply = self._message()
            if reply.get('id') == self.n:
                if 'error' in reply:
                    raise RuntimeError(f'{method}: {reply["error"]["message"]}')
                return reply['result']


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def sources():
    files = [p for p in (ROOT / 'src').rglob('*') if p.suffix in ('.js', '.mjs')]
    files += list((ROOT / 'netlify' / 'functions').rglob('*.mjs'))
    return sorted(r for r in (p.relative_to(ROOT).as_posix() for p in files) if r not in SKIP)


def code_lines(text):
    """(start, end) offsets, in the UTF-16 units Chrome counts in, of every line that holds code."""
    out, at, in_block = [], 0, False
    for line in text.splitlines(keepends=True):
        width = len(line.encode('utf-16-le')) // 2
        s = line.strip()
        if in_block:
            if '*/' in s:
                in_block = False
                s = s.split('*/', 1)[1].strip()
            else:
                s = ''
        while s.startswith('/*'):
            if '*/' in s:
                s = s.split('*/', 1)[1].strip()
            else:
                in_block, s = True, ''
        if s and not s.startswith('//'):
            lead = len(line) - len(line.lstrip())
            out.append((at + lead, at + len(line.rstrip().encode('utf-16-le')) // 2))
        at += width
    return out


def ran(functions, length):
    """One byte per character: 1 where this run executed it. Inner ranges override outer ones."""
    mark = bytearray(length)
    ranges = sorted((r for f in functions for r in f['ranges']), key=lambda r: (r['startOffset'], -r['endOffset']))
    for r in ranges:
        a, b = r['startOffset'], min(r['endOffset'], length)
        mark[a:b] = (b'\x01' if r['count'] else b'\x00') * max(0, b - a)
    return mark


def main():
    args = sys.argv[1:]
    check_only = '--check' in args
    names = [a for a in args if not a.startswith('--')]
    tests = [t for t in TESTS if not names or any(n in t for n in names)]
    if not tests:
        sys.exit(f'No test page matches {names}. The pages are: {", ".join(TESTS)}')
    if not Path(CHROME).exists():
        sys.exit(f'Chrome was not found at {CHROME}. Set CHROME=/path/to/chrome.')
    port = free_port()
    server = subprocess.Popen([sys.executable, str(ROOT / 'scripts/devserver.py'), str(port), '--mock'],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    profile = tempfile.mkdtemp()
    chrome = subprocess.Popen([CHROME, '--headless=new', '--disable-gpu', '--remote-debugging-port=0',
                               f'--user-data-dir={profile}', '--no-first-run', 'about:blank'],
                              stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    files = sources()
    text = {f: (ROOT / f).read_text() for f in files}
    covered = {f: bytearray(len(text[f].encode('utf-16-le')) // 2) for f in files}
    results, failures = [], []
    try:
        url = None
        for line in chrome.stderr:
            m = re.search(r'DevTools listening on (ws://\S+)', line)
            if m:
                url = m.group(1)
                break
        if not url:
            sys.exit('Chrome did not start.')
        for _ in range(100):
            try:
                socket.create_connection(('127.0.0.1', port), timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        b = Browser(url)
        for test in tests:
            context = b.call('Target.createBrowserContext')['browserContextId']
            target = b.call('Target.createTarget', {'url': 'about:blank', 'browserContextId': context})['targetId']
            s = b.call('Target.attachToTarget', {'targetId': target, 'flatten': True})['sessionId']
            b.call('Page.enable', session=s)
            b.call('Profiler.enable', session=s)
            b.call('Profiler.startPreciseCoverage', {'callCount': False, 'detailed': True}, session=s)
            b.call('Page.navigate', {'url': f'http://localhost:{port}/scripts/{test}'}, session=s)
            title, until = '', time.time() + 120
            while time.time() < until and not title.startswith(('PASS', 'FAIL')):
                time.sleep(.3)
                title = b.call('Runtime.evaluate', {'expression': 'document.title'}, session=s)['result'].get('value', '')
            results.append((test, title if title.startswith(('PASS', 'FAIL')) else 'DID NOT FINISH'))
            if not title.startswith('PASS'):
                why = b.call('Runtime.evaluate', {'expression': 'JSON.stringify((window.__results || []).filter((r) => !r.ok))',
                                                  'returnByValue': True}, session=s)['result'].get('value') or '[]'
                failures.extend((test, r['name'], r.get('why', '')) for r in json.loads(why))
            for script in b.call('Profiler.takePreciseCoverage', session=s)['result']:
                rel = urlsplit(script['url']).path.lstrip('/')
                if rel in covered:
                    mark = ran(script['functions'], len(covered[rel]))
                    covered[rel] = bytearray(x | y for x, y in zip(covered[rel], mark))
            b.call('Target.disposeBrowserContext', {'browserContextId': context})
    finally:
        chrome.terminate()
        server.terminate()
        chrome.wait()
        shutil.rmtree(profile, ignore_errors=True)

    for t, r in results:
        print(f'{r:<18} {t}')
    for t, name, why in failures:
        print(f'  FAIL in {t}: {name}: {why}')
    if check_only or names:
        if any(not r.startswith('PASS') for _, r in results):
            sys.exit(1)
        return

    rows = []
    for f in files:
        lines = code_lines(text[f])
        hit = sum(1 for a, z in lines if any(covered[f][a:z]))
        rows.append((f, hit, len(lines)))
    pct = lambda h, n: 100 * h / n if n else 100.0
    total_hit, total = sum(r[1] for r in rows), sum(r[2] for r in rows)
    touched = [r for r in rows if r[1]]
    out = [
        '# Code coverage',
        '',
        f'Measured {date.today().isoformat()} with `python3 scripts/coverage.py`.',
        '',
        f'**Line coverage: {pct(total_hit, total):.1f}%** ({total_hit:,} of {total:,} lines of JavaScript).',
        '',
        f'In the {len(touched)} files the tests reach: {pct(sum(r[1] for r in touched), sum(r[2] for r in touched)):.1f}%. '
        f'{len(rows) - len(touched)} of {len(rows)} files are not reached by any test.',
        '',
        '## Test runs',
        '',
        '| Test page | Result |', '| --- | --- |',
        *[f'| `scripts/{t}` | {r} |' for t, r in results],
        '',
        '## By file',
        '',
        '| File | Lines covered | Coverage |', '| --- | --- | --- |',
        *[f'| `{f}` | {h} of {n} | {pct(h, n):.1f}% |' for f, h, n in sorted(rows, key=lambda r: (-pct(r[1], r[2]), r[0]))],
        '',
        '## What is counted',
        '',
        'Blank lines and comment lines are not counted. A line is covered if any part of it ran. '
        'Python scripts, HTML, CSS and SQL are not measured. `src/config.js` is left out (settings only).',
        '',
    ]
    (ROOT / 'COVERAGE.md').write_text('\n'.join(out))
    print()
    for f, h, n in sorted(rows, key=lambda r: -pct(r[1], r[2])):
        if h:
            print(f'{pct(h, n):6.1f}%  {h:>5}/{n:<5} {f}')
    print(f'\nLine coverage: {pct(total_hit, total):.1f}% ({total_hit} of {total}). Written to COVERAGE.md.')
    if any(not r.startswith('PASS') for _, r in results):
        sys.exit(1)


if __name__ == '__main__':
    main()
