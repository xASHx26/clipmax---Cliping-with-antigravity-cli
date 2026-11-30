// Isolated local HTTP checks. No real social tokens, uploads or user projects.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
const dir = await mkdtemp(join(tmpdir(), 'clipmax-social-http-'));
const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), CLIPMAX_DATA_DIR: join(dir, 'projects'), CLIPMAX_SETTINGS_DIR: dir, CLIPMAX_VAULT_KEY: randomBytes(32).toString('base64') } });
let logs = ''; child.stderr.on('data', value => { logs += value; }); child.stdout.on('data', () => {});
const origin = `http://127.0.0.1:${port}`;
const request = (path, body) => fetch(origin + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) { try { if ((await request('/healthz')).ok) { ready = true; break; } } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready, 'Isolated server did not start: ' + logs.slice(-500));
  for (const path of ['/social.js', '/social.css']) { const result = await request(path); assert.equal(result.status, 200); assert.ok((await result.text()).length > 100); }
  const before = await (await request('/api/social/dashboard')).json(); assert.deepEqual(before.accounts, []); assert.equal(before.combined.likes.value, null);
  const refresh = await request('/api/social/dashboard/refresh', {}); assert.equal(refresh.status, 202);
  const start = await (await request('/api/oauth/start', { platform: 'instagram', clientId: '123', clientSecret: 'fixture-meta-app-secret', desktop: false })).json();
  assert.equal(start.redirectUri, `${origin}/oauth/callback/meta`); assert.match(start.url, /^https:\/\/www.facebook.com\//);
  const status = await (await request('/api/status')).json(); assert.equal(status.accounts.oauthReady.meta, true); assert.equal(status.accounts.accounts.length, 0); assert.ok(!JSON.stringify(status).includes('fixture-meta-app-secret'));
  assert.ok(!(await readFile(join(dir, 'connections.enc'), 'utf8')).includes('fixture-meta-app-secret'));
  const rejected = await request('/api/oauth/meta/callback', { state: 'b'.repeat(48), code: 'invalid' }); assert.equal(rejected.status, 400);
  const cancelled = await request('/api/oauth/meta/callback', { state: start.attemptId, error: 'access_denied' }); assert.equal(cancelled.status, 400);
  const attempt = await (await request('/api/oauth/' + start.attemptId)).json(); assert.equal(attempt.status, 'failed');
  assert.equal((await request('/api/connections/meta/select', { attemptId: start.attemptId, pageId: '111', facebook: true })).status, 400);
  assert.equal((await (await request('/api/connections')).json()).accounts.length, 0);
  const denied = await fetch(origin + '/api/social/dashboard', { headers: { Origin: 'https://evil.example' } }); assert.equal(denied.status, 403);
  console.log('PASS: Isolated social API/static routes, encrypted Meta app setup, callback state/cancellation, empty metrics and cross-origin protection.');
} finally {
  child.kill(); await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
  await rm(dir, { recursive: true, force: true });
}
