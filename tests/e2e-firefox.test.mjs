// End-to-end test: the real extension in Firefox, with github.com simulated by fixtures.
// Run with: npm run test:e2e:firefox (needs Firefox 140+ and Node 22+, no npm install).
// Set FIREFOX_PATH to use a given Firefox build.
//
// Firefox is driven with WebDriver BiDi, without any library: webExtension.install loads
// the extension as a temporary add-on, network.addIntercept + network.provideResponse
// serve the fixtures. Unlike the Chromium test, the redirects of github.com are real here
// (/changes to /files, raw files to raw.githubusercontent.com), and the test checks that
// the session cookie goes to github.com only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHA, SECTION, fakeGithub } from './fixtures.mjs';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIREFOX =
  process.env.FIREFOX_PATH ||
  { darwin: '/Applications/Firefox.app/Contents/MacOS/firefox', win32: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' }[process.platform] ||
  'firefox';

// Minimal WebDriver BiDi client.
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('cannot connect to ' + wsUrl)), { once: true });
  });
  let lastId = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'event') return listeners.forEach((fn) => fn(msg.method, msg.params));
    const call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    if (msg.type === 'error') call.reject(new Error(`${call.method}: ${msg.error}: ${msg.message}`));
    else call.resolve(msg.result);
  });
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++lastId;
        pending.set(id, { method, resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    on: (fn) => listeners.push(fn),
    close: () => ws.close(),
  };
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'required-approvals-firefox-'));
  fs.writeFileSync(
    path.join(profile, 'user.js'),
    ['browser.shell.checkDefaultBrowser', 'datareporting.policy.dataSubmissionEnabled', 'app.update.enabled']
      .map((pref) => `user_pref("${pref}", false);`)
      .join('\n')
  );
  const firefox = spawn(FIREFOX, ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port=0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const wsUrl = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Firefox did not start (${FIREFOX}):\n${output}`)), 30_000);
    const read = (chunk) => {
      output += chunk;
      const m = output.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    firefox.stdout.on('data', read);
    firefox.stderr.on('data', read);
    firefox.on('error', (e) => reject(new Error(`cannot run Firefox (${FIREFOX}): ${e.message}`)));
  });

  const bidi = await connect(wsUrl + '/session');
  const close = async () => {
    bidi.close();
    firefox.kill();
    await new Promise((resolve) => firefox.once('exit', resolve));
    fs.rmSync(profile, { recursive: true, force: true });
  };

  try {
    await bidi.send('session.new', { capabilities: {} });
    await bidi.send('webExtension.install', { extensionData: { type: 'path', path: EXT } });

    // A session cookie on both hosts: only github.com may receive it.
    for (const domain of ['github.com', 'raw.githubusercontent.com']) {
      await bidi.send('storage.setCookie', {
        cookie: { name: 'user_session', value: { type: 'string', value: 'secret' }, domain, path: '/', secure: true },
      });
    }

    const requests = [];
    const errors = [];
    bidi.on((method, params) => {
      if (method === 'log.entryAdded' && params.level === 'error' && params.type === 'javascript') errors.push(params.text);
      if (method !== 'network.beforeRequestSent' || !params.isBlocked) return;
      const url = new URL(params.request.url);
      const cookie = params.request.headers.find((h) => h.name.toLowerCase() === 'cookie')?.value.value || '';
      if (url.pathname !== '/favicon.ico') {
        requests.push({ path: (url.hostname === 'github.com' ? '' : url.hostname) + url.pathname + url.search, cookie });
      }
      const { status, headers, body } = fakeGithub(url, { redirects: true });
      bidi
        .send('network.provideResponse', {
          request: params.request.request,
          statusCode: status,
          reasonPhrase: status === 200 ? 'OK' : status === 302 ? 'Found' : 'Not Found',
          headers: Object.entries(headers).map(([name, value]) => ({ name, value: { type: 'string', value } })),
          body: { type: 'string', value: body },
        })
        .catch((e) => errors.push(e.message));
    });
    await bidi.send('session.subscribe', { events: ['network.beforeRequestSent', 'log.entryAdded'] });
    await bidi.send('network.addIntercept', {
      phases: ['beforeRequestSent'],
      urlPatterns: ['github.com', 'raw.githubusercontent.com'].map((hostname) => ({ type: 'pattern', protocol: 'https', hostname })),
    });

    const { contexts } = await bidi.send('browsingContext.getTree', {});
    const context = contexts[0].context;
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await bidi.send('script.evaluate', { target: { context }, expression, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.text);
      return result.value;
    };
    const goto = (url) => bidi.send('browsingContext.navigate', { context, url, wait: 'complete' });
    return { evaluate, goto, requests, errors, close };
  } catch (e) {
    await close();
    throw e;
  }
}

const sectionText = (ff) => ff.evaluate(`document.querySelector(${JSON.stringify(SECTION)})?.innerText ?? '(no section)'`);
async function waitFor(ff, text) {
  const until = Date.now() + 10_000;
  let shown = '';
  while (Date.now() < until) {
    shown = await sectionText(ff);
    if (shown.includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`"${text}" not shown. Section:\n${shown}`);
}
const paths = (requests) => requests.map((r) => r.path).sort();

test('Firefox: new view, live status, navigation, cache, classic view and cookies', async () => {
  const ff = await launch();
  const { requests, errors } = ff;

  try {
    // First visit: result computed from /changes and CODEOWNERS (through the raw redirect).
    await ff.goto('https://github.com/o/r/pull/1');
    await waitFor(ff, 'Required approvals: 0 of 4 approved');
    const text = await sectionText(ff);
    assert.match(text, /team-a/);
    assert.match(text, /OR/);
    assert.match(text, /also in 1 other card/);
    assert.match(text, /This PR edits CODEOWNERS/);
    assert.match(text, /c default → team-c/);
    // Icons are real SVG elements, drawn with a size.
    assert.equal(await ff.evaluate(`[...document.querySelectorAll('${SECTION} svg')].every((s) => s.namespaceURI === 'http://www.w3.org/2000/svg' && s.getBoundingClientRect().width === 12)`), true);
    // Placed right after the Reviewers block.
    assert.equal(await ff.evaluate(`document.querySelector('${SECTION}').previousElementSibling.textContent.includes('Reviewers')`), true);
    assert.deepEqual(paths(requests.slice(1)), [
      '/o/r/pull/1/changes',
      '/o/r/raw/main/.github/CODEOWNERS',
      `/o/r/raw/${SHA}/.github/CODEOWNERS`,
      'raw.githubusercontent.com/o/r/main/.github/CODEOWNERS?token=one-time',
      `raw.githubusercontent.com/o/r/${SHA}/.github/CODEOWNERS?token=one-time`,
    ].sort());
    // The session cookie goes to github.com, never to raw.githubusercontent.com.
    for (const r of requests) {
      assert.equal(r.cookie.includes('user_session=secret'), !r.path.startsWith('raw.'), `cookie of ${r.path}: "${r.cookie}"`);
    }

    // Live status: a team-a member approves. team-a is in 2 cards.
    await ff.evaluate(`document.querySelector('section').insertAdjacentHTML('beforeend',
      '<ul aria-label="Members of org/team-a"><li><span>alice approved these changes</span></li></ul>')`);
    await waitFor(ff, 'Required approvals: 2 of 4 approved');

    // Navigation inside GitHub to PR 2: the page still holds the data of PR 1
    // (base "main"), but PR 2 targets "release".
    requests.length = 0;
    await ff.evaluate(`history.pushState({}, '', '/o/r/pull/2');
      document.querySelector('#sidebar').innerHTML = '<section><h4><button><span>Reviewers</span></button></h4></section>'`);
    await waitFor(ff, 'release-owners');
    assert.match(await ff.evaluate(`document.querySelector('${SECTION} [title^="From CODEOWNERS"]').title`), /"release"/);
    assert.deepEqual(paths(requests), [
      '/o/r/pull/2/changes',
      '/o/r/raw/release/.github/CODEOWNERS',
      'raw.githubusercontent.com/o/r/release/.github/CODEOWNERS?token=one-time',
    ]);

    // Revisit PR 1 with a full page load: the cache (storage.local) answers, no request.
    requests.length = 0;
    await ff.goto('https://github.com/o/r/pull/1');
    await waitFor(ff, 'Required approvals: 0 of 4 approved');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(paths(requests), ['/o/r/pull/1']);

    // Classic view: /changes redirects to /files.
    requests.length = 0;
    await ff.goto('https://github.com/o/r/pull/3');
    await waitFor(ff, 'Required approvals: 0 of 2 approved');
    assert.match(await sectionText(ff), /team-b/);
    assert.doesNotMatch(await sectionText(ff), /Approximate/);
    assert.deepEqual(paths(requests.slice(1)), [
      '/o/r/pull/3/changes',
      '/o/r/pull/3/files',
      `/o/r/pull/3/show_toc?base_sha=b&sha1=b&sha2=${SHA}`,
      // no CODEOWNERS request: the file of "main" is still in the cache
    ].sort());

    assert.deepEqual(errors, []);
  } finally {
    await ff.close();
  }
});
