// CI smoke test: boots the API against a throwaway MongoDB and checks key endpoints,
// including the access rules (public vs. private article data, admin-only routes).
//
// Run:  MONGO_URI=mongodb://localhost:27017/journal_ci npm run test:smoke
// Never point MONGO_URI at the production database: this creates test users/articles.
const { spawn } = require('child_process');
const path = require('path');

const PORT = process.env.PORT || '5055';
const BASE = `http://localhost:${PORT}`;
const uri = process.env.MONGO_URI || '';

if (!uri || /mongodb\.net|mongodb\+srv/i.test(uri)) {
  console.error('Refusing to run: set MONGO_URI to a throwaway local database (not Atlas/production).');
  process.exit(1);
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const api = async (route, { method = 'GET', token, json, form } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const body = json ? JSON.stringify(json) : form;
  const res = await fetch(BASE + route, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};

const startServer = () => new Promise((resolve, reject) => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT, STALE_CHECK_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let listening = false;
  let dbReady = false;
  const timer = setTimeout(() => reject(new Error(`Server did not start within 60s.\n${output}`)), 60000);
  const onData = (chunk) => {
    output += chunk;
    if (/Server running/.test(output)) listening = true;
    if (/MongoDB Connected/.test(output)) dbReady = true;
    if (listening && dbReady) { clearTimeout(timer); resolve(server); }
  };
  server.stdout.on('data', onData);
  server.stderr.on('data', onData);
  server.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited early (code ${code}).\n${output}`)); });
});

(async () => {
  let server;
  try {
    server = await startServer();
    check('server boots and connects to MongoDB', true);

    let r = await api('/');
    check('GET / responds', r.status === 200 && /API is running/.test(r.data));
    r = await api('/api/issues');
    check('GET /api/issues is public', r.status === 200 && Array.isArray(r.data));
    r = await api('/api/articles');
    check('GET /api/articles is public', r.status === 200 && Array.isArray(r.data));

    // Admin-only routes reject anonymous users
    for (const route of ['/api/articles/stats', '/api/articles/attention', '/api/users', '/api/inquiries']) {
      r = await api(route);
      check(`${route} requires login`, r.status === 401, `status ${r.status}`);
    }

    // Register + login
    const email = `ci-${Date.now()}@example.com`;
    const password = 'CiSmoke#2026a';
    r = await api('/api/users/register', { method: 'POST', json: { name: 'CI Author', email, password } });
    check('register', r.status === 201, `status ${r.status}`);
    r = await api('/api/users/register', { method: 'POST', json: { name: 'CI Weak', email: `weak-${email}`, password: 'short' } });
    check('weak passwords are rejected', r.status === 400);
    r = await api('/api/users/login', { method: 'POST', json: { email, password } });
    const token = r.data && r.data.token;
    check('login returns a token', r.status === 200 && !!token);
    r = await api('/api/users/login', { method: 'POST', json: { email, password: 'wrong-Password1!' } });
    check('wrong password is rejected', r.status === 401);
    r = await api('/api/users/profile', { token });
    check('profile with token', r.status === 200 && r.data.email === email);
    r = await api('/api/articles/stats', { token });
    check('authors cannot use admin routes', r.status === 401);
    r = await api('/api/issues/publish', { method: 'POST', token, json: { volume: 99, issue: 1, title: 'CI should not create this' } });
    check('authors cannot publish an issue', r.status === 401, `status ${r.status}`);
    r = await api('/api/issues/next-number/1', { token });
    check('authors cannot read the next issue number', r.status === 401, `status ${r.status}`);

    // Submit an article as multipart (like the submit page) with a manuscript file
    const pdfBytes = Buffer.from('%PDF-1.4\n% CI smoke test manuscript\n%%EOF\n');
    const form = new FormData();
    form.append('title', 'CI smoke test article');
    form.append('abstract', 'Created by the CI smoke test.');
    form.append('authors', JSON.stringify([{ firstName: 'CI', lastName: 'Author', email }]));
    form.append('manuscript', new Blob([pdfBytes], { type: 'application/pdf' }), 'ci manuscript.pdf');
    r = await api('/api/articles', { method: 'POST', token, form });
    const articleId = r.data && r.data._id;
    check('submit article', r.status === 201 && /^AJSE-\d{4}-\d{4}/.test(r.data.manuscriptId || ''), r.data.manuscriptId);

    // The manuscript is stored on the server's disk and served back from /uploads
    const fileUrl = r.data && r.data.manuscriptUrl;
    check('manuscript saved to server storage', typeof fileUrl === 'string' && fileUrl.startsWith(`${BASE}/uploads/manuscripts/`), fileUrl);
    if (fileUrl) {
      const fileRes = await fetch(fileUrl);
      const body = Buffer.from(await fileRes.arrayBuffer());
      check('stored manuscript can be downloaded', fileRes.status === 200 && body.equals(pdfBytes), `status ${fileRes.status}`);
    }
    const legacy = await fetch(`${BASE}/uploads/dummy.pdf`);
    check('older files in the repository uploads folder still served', legacy.status === 200, `status ${legacy.status}`);
    const traversal = await fetch(`${BASE}/uploads/..%2fserver.js`);
    check('uploads folder does not expose other files', traversal.status === 404 || traversal.status === 403, `status ${traversal.status}`);
    r = await api(`/api/articles/${articleId}`);
    check('unpublished article hidden from the public', r.status === 404, `status ${r.status}`);
    r = await api('/api/articles');
    check('public list excludes unpublished articles', !r.data.some(a => a._id === articleId));
    r = await api(`/api/articles/${articleId}`, { token });
    check('author can see their own submission', r.status === 200 && r.data.authors[0].email === email);
    r = await api('/api/articles/my-articles', { token });
    check('my-articles lists it', r.status === 200 && r.data.length === 1);
    r = await api(`/api/articles/${articleId}/revise`, { method: 'PUT', token, form: new FormData() });
    check('revision refused when none requested', r.status === 400);
    const proofForm = new FormData();
    proofForm.append('items', JSON.stringify([{ field: 'title', instruction: 'CI' }]));
    r = await api(`/api/articles/${articleId}/proof`, { method: 'POST', token, form: proofForm });
    check('authors cannot send a proof', r.status === 401, `status ${r.status}`);
    r = await api(`/api/articles/${articleId}/proof`, { method: 'PUT', token, form: new FormData() });
    check('proof return refused when no proof was sent', r.status === 400, `status ${r.status}`);

    // Google sign-in code exchange rejects bad codes
    r = await api('/api/users/auth/exchange', { method: 'POST', json: { code: 'not-a-real-code' } });
    check('invalid sign-in code rejected', r.status === 400);
  } catch (err) {
    check('unexpected error', false, err.message);
  } finally {
    if (server) server.kill();
    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} smoke checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
