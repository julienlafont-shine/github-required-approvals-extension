// Fake github.com shared by the end-to-end tests (Chromium and Firefox).

export const SHA = 'a'.repeat(40);
export const SECTION = '#tm-required-approvals';

const CODEOWNERS = {
  main: ['*  @org/default', 'libs/a/  @org/team-a', 'libs/b/  @org/team-b @org/team-c', 'libs/d/  @org/team-a @org/team-d'].join('\n'),
  release: '*  @org/release-owners',
  [SHA]: ['*  @org/default', 'libs/a/  @org/team-a', 'libs/b/  @org/team-b @org/team-c', 'libs/c/  @org/team-c', 'libs/d/  @org/team-a @org/team-d'].join('\n'),
};

const PRS = {
  1: { base: 'main', files: ['libs/a/x.ts', 'libs/b/y.ts', 'libs/c/z.ts', 'libs/d/w.ts', '.github/CODEOWNERS'] },
  2: { base: 'release', files: ['libs/a/x.ts'] },
  3: { base: 'main', files: ['libs/a/x.ts', 'libs/b/very/long/path/file.ts'], classic: true },
};

const padding = (size) => `<!-- ${'x'.repeat(size)} -->`;

// New view sidebar: section > h4 > button > span "Reviewers".
const newSidebar = `<section><h4><button><span>Reviewers</span></button></h4>
  <ul><li><span>org/team-a: pending</span></li></ul></section><section><h4>Assignees</h4></section>`;
// Classic sidebar: div.discussion-sidebar-item > form > h3 "Reviewers".
const classicSidebar = `<div class="discussion-sidebar-item"><form><h3>Reviewers</h3>
  <p>org/team-a: pending</p></form></div><div class="discussion-sidebar-item"><h3>Assignees</h3></div>`;

function prPage(n) {
  const pr = PRS[n];
  const data = pr.classic ? '' : `<script type="application/json">{"payload":{"baseBranch":"${pr.base}","headSha":"${SHA}"}}</script>`;
  return `<!doctype html><html><head><title>PR ${n}</title></head><body>
    <main><h1>PR ${n}</h1>${padding(50_000)}<aside id="sidebar">${pr.classic ? classicSidebar : newSidebar}</aside></main>
    ${data}</body></html>`;
}

function changesPage(n) {
  const pr = PRS[n];
  const summaries = JSON.stringify(pr.files.map((p) => ({ path: p, changeType: 'MODIFIED' })));
  return `<!doctype html><html><body>${padding(100_000)}<script type="application/json">` +
    `{"payload":{"baseBranch":"${pr.base}","headSha":"${SHA}","diffSummaries":${summaries},"x":"${'y'.repeat(2_000_000)}"}}` +
    `</script></body></html>`;
}

function classicFilesPage(n) {
  const pr = PRS[n];
  return `<!doctype html><html><body>
    <span title="o/r:${pr.base}" class="commit-ref css-truncate expandable "></span>
    <span title="fork/r:feature" class="commit-ref css-truncate expandable head-ref"></span>
    <a href="/o/r/pull/${n}/show_toc?base_sha=b&amp;sha1=b&amp;sha2=${SHA}">Jump to file</a>
    ${pr.files.map((f) => `<div data-tagsearch-path="${f}"></div>`).join('')}</body></html>`;
}

function tocPage(n) {
  const short = (f) => (f.length > 20 ? '...' + f.slice(-15) : f);
  return PRS[n].files.map((f, i) => `<a href="#diff-${i}"><span class="description">${short(f)}</span></a>`).join('\n');
}

// Response for a request to the fake github.com: { status, headers, body }.
// With `redirects`, it behaves like github.com: the classic view redirects /changes to
// /files, and raw files redirect to raw.githubusercontent.com. Without it (Playwright
// does not route the request that follows a fulfilled redirect), /changes answers 404,
// which takes the same /files fallback, and raw files are served by github.com directly.
export function fakeGithub(url, { redirects = false } = {}) {
  const html = (body) => ({ status: 200, headers: { 'Content-Type': 'text/html' }, body });
  const text = (body, headers = {}) => ({ status: 200, headers: { 'Content-Type': 'text/plain', ...headers }, body });
  const redirect = (location) => ({ status: 302, headers: { Location: location }, body: '' });
  const notFound = { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'not found' };
  let m;

  if (url.hostname === 'raw.githubusercontent.com') {
    // Like the real one: no cookie needed (one-time token), CORS open to any origin.
    m = url.pathname.match(/^\/o\/r\/([^/]+)\/\.github\/CODEOWNERS$/);
    return m && CODEOWNERS[m[1]] && url.searchParams.get('token') ? text(CODEOWNERS[m[1]], { 'Access-Control-Allow-Origin': '*' }) : notFound;
  }
  if (url.hostname !== 'github.com') return notFound;

  if ((m = url.pathname.match(/^\/o\/r\/pull\/(\d+)$/))) return html(prPage(m[1]));
  if ((m = url.pathname.match(/^\/o\/r\/pull\/(\d+)\/changes$/))) {
    if (!PRS[m[1]].classic) return html(changesPage(m[1]));
    return redirects ? redirect(`https://github.com/o/r/pull/${m[1]}/files`) : notFound;
  }
  if ((m = url.pathname.match(/^\/o\/r\/pull\/(\d+)\/files$/))) return html(classicFilesPage(m[1]));
  if ((m = url.pathname.match(/^\/o\/r\/pull\/(\d+)\/show_toc$/))) return html(tocPage(m[1]));
  if ((m = url.pathname.match(/^\/o\/r\/raw\/([^/]+)\/\.github\/CODEOWNERS$/)) && CODEOWNERS[m[1]]) {
    if (redirects) return redirect(`https://raw.githubusercontent.com/o/r/${m[1]}/.github/CODEOWNERS?token=one-time`);
    return text(CODEOWNERS[m[1]]);
  }
  return notFound;
}
