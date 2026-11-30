import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { Connections } from '../lib/connections.mjs';
import { META_DESKTOP_REDIRECT } from '../lib/meta-connections.mjs';
import { autoUploadSettings, maybeAutoUpload } from '../lib/auto-publish.mjs';
import { connectionStatus } from '../lib/publish.mjs';
const { metaAuthRequest, metaAuthCallback } = createRequire(import.meta.url)('../desktop/meta-auth.cjs');
const permissions = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'];
function fixture({ denied = [], tasks = ['CREATE_CONTENT', 'ANALYZE'], linked = '222', pagination = false } = {}) {
  const calls = [];
  const fetcher = async (value, options) => {
    const url = new URL(value); calls.push({ url, options });
    assert.equal(url.origin, 'https://graph.facebook.com'); assert.equal(options.redirect, 'error');
    let data;
    if (url.pathname.endsWith('/oauth/access_token')) data = { access_token: url.searchParams.has('code') ? 'short-user-secret' : 'long-user-secret', expires_in: 5184000 };
    else if (url.pathname.endsWith('/me/permissions')) data = { data: permissions.map(permission => ({ permission, status: denied.includes(permission) ? 'declined' : 'granted' })) };
    else if (url.pathname.endsWith('/me/accounts')) data = { data: [{ id: url.searchParams.has('after') ? '333' : '111', name: 'My Page', tasks, access_token: 'page-secret' }], ...(pagination && !url.searchParams.has('after') ? { paging: { next: 'https://evil.invalid/?access_token=never-follow', cursors: { after: 'next-cursor' } } } : {}) };
    else data = { id: url.pathname.split('/').at(-1), name: 'My Page', ...(linked ? { instagram_business_account: { id: linked, username: 'creator', name: 'Creator Studio' } } : {}) };
    return new Response(JSON.stringify(data));
  };
  return { vault: new Connections('.', null, fetcher), fetcher, calls };
}
test('Meta OAuth uses CSRF state, a desktop callback and long-lived token exchange before Page selection', async () => {
  const { vault, calls } = fixture();
  const start = await vault.beginOAuth({ platform: 'facebook', clientId: '123', clientSecret: 'app-secret', desktop: true, insights: true }, 'http://127.0.0.1:4310');
  const url = new URL(start.url);
  assert.equal(start.redirectUri, META_DESKTOP_REDIRECT); assert.equal(url.searchParams.get('response_type'), 'code');
  assert.ok(url.searchParams.get('scope').includes('instagram_content_publish')); assert.ok(url.searchParams.get('scope').includes('read_insights'));
  assert.ok(!start.url.includes('app-secret'));
  await assert.rejects(vault.callback('meta', new URLSearchParams({ state: 'bad', code: 'code' })), /expired/);
  await vault.callback('meta', new URLSearchParams({ state: start.attemptId, code: 'code' }));
  assert.equal(calls[0].url.searchParams.get('redirect_uri'), META_DESKTOP_REDIRECT);
  assert.equal(calls[1].url.searchParams.get('grant_type'), 'fb_exchange_token');
  assert.equal(vault.oauthStatus(start.attemptId).status, 'selecting'); assert.equal(vault.summary().accounts.length, 0);
  assert.ok(!JSON.stringify(vault.metaPages(start.attemptId)).includes('secret'));
  await assert.rejects(vault.callback('meta', new URLSearchParams({ state: start.attemptId, code: 'code' })), /already used/);
  assert.equal(vault.pending.get(start.attemptId).clientSecret, undefined);
});
test('Meta Page picker verifies both destinations, saves encrypted credentials and binds auto upload to exact accounts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clipmax-meta-')), key = randomBytes(32).toString('base64');
  const { fetcher } = fixture(), vault = new Connections(dir, key, fetcher);
  try {
    const draft = await vault.discoverMeta({ accessToken: 'user-secret' });
    assert.ok(!JSON.stringify(draft).includes('secret'));
    await assert.rejects(vault.connectMeta({ attemptId: draft.attemptId, pageId: '999', facebook: true }), /Choose a Page/);
    await vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true, instagram: true });
    assert.equal(vault.summary().accounts.length, 2);
    const ig = vault.summary().accounts.find(a => a.platform === 'instagram');
    assert.equal(ig.username, 'creator'); assert.equal(ig.parentPage.id, '111'); assert.ok(ig.verifiedAt);
    assert.ok(!JSON.stringify(vault.summary()).includes('secret'));
    assert.ok(!(await readFile(join(dir, 'connections.enc'), 'utf8')).includes('page-secret'));
    const restored = new Connections(dir, key, fetcher); await restored.load();
    assert.equal(connectionStatus(await restored.readyConfig(['facebook','instagram'])).instagram, true);
    assert.equal(restored.config().FACEBOOK_PAGE_ID, '111');
    const setting = autoUploadSettings({ enabled: true, consent: true, platforms: ['facebook','instagram'] }, restored.summary().accounts, connectionStatus(restored.config()));
    assert.equal(setting.accountIds.instagram, ig.id);
    const job = { status: 'ready', autoUpload: setting, clips: [{ id: 'clip-1' }] }; let started = false;
    assert.equal(await maybeAutoUpload(job, { accounts: restored.summary().accounts, save: async () => {}, start: async (_clips, targets) => { started = true; assert.deepEqual(targets,['facebook','instagram']); } }), true); assert.equal(started, true);
    const next = await vault.discoverMeta({ accessToken: 'user-secret' });
    await vault.connectMeta({ attemptId: next.attemptId, pageId: '111', facebook: true, instagram: true });
    assert.equal(vault.summary().accounts.length, 2); assert.equal(vault.summary().accounts.find(a => a.platform === 'instagram').id, ig.id);
    await assert.rejects(vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true }), /already used/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Page permissions and tasks are enforced; Instagram can connect without Facebook publishing permission', async () => {
  const { vault } = fixture({ denied: ['pages_manage_posts'], tasks: ['ANALYZE'] });
  const draft = await vault.discoverMeta({ accessToken: 'user' }); assert.equal(draft.pages[0].canPublish, false);
  await assert.rejects(vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true }), /CREATE_CONTENT/);
  await vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', instagram: true });
  assert.equal(vault.summary().accounts[0].platform, 'instagram');
  const denied = fixture({ denied: ['pages_show_list'] });
  await assert.rejects(denied.vault.discoverMeta({ accessToken: 'user' }), /pages_show_list/);
  const personal = fixture({ linked: null }); const noIG = await personal.vault.discoverMeta({ accessToken: 'user' });
  await assert.rejects(personal.vault.connectMeta({ attemptId: noIG.attemptId, pageId: '111', instagram: true }), /Business or Creator/);
});
test('changed Instagram links cannot silently change the auto-post destination', async () => {
  const { vault } = fixture(); const draft = await vault.discoverMeta({ accessToken: 'user' });
  vault.fetch = fixture({ linked: '999' }).fetcher;
  await assert.rejects(vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true, instagram: true }), /changed/);
  assert.equal(vault.summary().accounts.length, 0); assert.equal(vault.oauthStatus(draft.attemptId).status, 'selecting');
});
test('Meta discovery rebuilds pagination on a trusted host and expires transient credentials', async () => {
  const { vault, calls } = fixture({ pagination: true });
  const draft = await vault.discoverMeta({ accessToken: 'user' }); assert.equal(draft.pages.length, 2);
  assert.ok(calls.some(call => call.url.searchParams.get('after') === 'next-cursor'));
  vault.pending.get(draft.attemptId).createdAt -= 600001;
  await assert.rejects(vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true }), /expired/);
});
test('Meta authorization failures never invent connected accounts or refresh Meta tokens at TikTok', async () => {
  const { vault } = fixture(); const draft = await vault.discoverMeta({ accessToken: 'user' });
  await vault.connectMeta({ attemptId: draft.attemptId, pageId: '111', facebook: true });
  vault.state.accounts[0].expiresAt = Date.now() - 1;
  let requests = 0; vault.fetch = async () => { requests++; throw new Error('Should not request'); };
  await assert.rejects(vault.readyConfig(['facebook']), /expired/); assert.equal(requests, 0);
  delete vault.state.accounts[0].expiresAt;
  vault.fetch = async () => new Response(JSON.stringify({ error: { code: 190 } }), { status: 400 });
  await assert.rejects(vault.readyConfig(['facebook']), /authorization failed/); assert.equal(vault.summary().accounts[0].needsReconnect, true);
});
test('desktop Meta auth only accepts the official authorization and exact CSRF callback', () => {
  const state = 'a'.repeat(48), url = `https://www.facebook.com/v27.0/dialog/oauth?redirect_uri=${encodeURIComponent(META_DESKTOP_REDIRECT)}&response_type=code&state=${state}`;
  assert.equal(metaAuthRequest(url).state, state);
  assert.throws(() => metaAuthRequest(url.replace('www.facebook.com', 'evil.example')), /Unsupported/);
  assert.throws(() => metaAuthRequest(url.replace(encodeURIComponent(META_DESKTOP_REDIRECT), encodeURIComponent('https://evil.example'))), /Unsupported/);
  assert.equal(metaAuthCallback('https://evil.example/connect/login_success.html?code=x', state), null);
  assert.throws(() => metaAuthCallback(`${META_DESKTOP_REDIRECT}?code=x&state=bad`, state), /did not match/);
  assert.deepEqual(metaAuthCallback(`${META_DESKTOP_REDIRECT}?code=x&state=${state}`, state), { state, code: 'x', error: '' });
});
