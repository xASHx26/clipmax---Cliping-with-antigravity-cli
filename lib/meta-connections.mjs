import { randomBytes, randomUUID } from 'node:crypto';

export const META_DESKTOP_REDIRECT = 'https://www.facebook.com/connect/login_success.html';
export const metaVersion = () => process.env.META_API_VERSION || 'v27.0';
const pagePermissions = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
const instagramPermissions = ['instagram_basic', 'instagram_content_publish'];
const publicPage = page => ({ id: page.id, name: page.name, canPublish: page.canPublish,
  instagram: page.instagram && { id: page.instagram.id, username: page.instagram.username, name: page.instagram.name }, instagramError: page.instagramError });

export function metaAttempt(vault, id, status) {
  const attempt = vault.pending.get(id);
  if (!attempt || attempt.platform !== 'meta' || Date.now() - attempt.createdAt > 600000 || status && attempt.status !== status) throw new Error('Meta sign-in expired or was already used. Start again from Connections.');
  return attempt;
}
function remember(vault, id, attempt) {
  for (const [key, value] of vault.pending) if (Date.now() - value.createdAt > 600000) vault.pending.delete(key);
  vault.pending.set(id, attempt);
  const timer = setTimeout(() => { if (vault.pending.get(id) === attempt) vault.pending.delete(id); }, Math.max(1, attempt.createdAt + 600000 - Date.now()));
  timer.unref?.();
}
export async function beginMetaOAuth(vault, input, origin) {
  const prior = vault.state.apps.meta || {};
  const clientId = String(input.clientId || prior.clientId || '').trim();
  const clientSecret = String(input.clientSecret || prior.clientSecret || '').trim();
  const configId = String(input.configId || prior.configId || '').trim();
  if (!/^\d+$/.test(clientId) || !clientSecret) throw new Error('Save your Meta app ID and app secret once, or choose Discover Pages with a Meta User token.');
  if (configId && !/^\d+$/.test(configId)) throw new Error('Use the numeric Facebook Login for Business configuration ID.');
  vault.state.apps.meta = { clientId, clientSecret, configId }; await vault.save();
  const state = randomBytes(24).toString('hex');
  const redirect = input.desktop === true ? META_DESKTOP_REDIRECT : `${origin}/oauth/callback/meta`;
  remember(vault, state, { platform: 'meta', status: 'waiting', createdAt: Date.now(), clientId, clientSecret, redirect });
  const url = new URL(`https://www.facebook.com/${metaVersion()}/dialog/oauth`);
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, state, response_type: 'code',
    ...(configId ? { config_id: configId } : { scope: [...pagePermissions, ...instagramPermissions, ...(input.insights === true ? ['read_insights', 'pages_manage_engagement', 'instagram_manage_insights'] : [])].join(',') }) }).toString();
  return { url: url.href, attemptId: state, redirectUri: redirect, desktop: input.desktop === true };
}

export async function discoverMetaPages(vault, token, tokens = {}, attemptId) {
  if (!token || typeof token !== 'string' || token.length > 16000) throw new Error('Provide an authorized Meta User access token to find your Pages.');
  const permissionData = await vault.json(`https://graph.facebook.com/${metaVersion()}/me/permissions`, { token });
  const permissions = new Set((permissionData.data || []).filter(p => p.status === 'granted').map(p => p.permission));
  if (!permissions.has('pages_show_list')) throw new Error('Grant pages_show_list and select the Facebook Pages you want to connect, then sign in again.');
  const pages = [], seen = new Set(); let after;
  // Rebuild pagination URLs ourselves: API next links can contain credentials.
  for (let i = 0; i < 20; i++) {
    const url = new URL(`https://graph.facebook.com/${metaVersion()}/me/accounts`);
    url.search = new URLSearchParams({ fields: 'id,name,access_token,tasks', limit: '100', ...(after ? { after } : {}) }).toString();
    const result = await vault.json(url.href, { token });
    for (const value of result.data || []) {
      const id = String(value.id || ''); if (!/^\d+$/.test(id) || seen.has(id) || !value.access_token) continue;
      seen.add(id);
      const tasks = Array.isArray(value.tasks) ? value.tasks : [];
      const page = { id, name: String(value.name || 'Facebook Page').slice(0, 200), token: value.access_token,
        canPublish: pagePermissions.every(p => permissions.has(p)) && tasks.some(t => ['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL'].includes(t)) };
      if (instagramPermissions.every(p => permissions.has(p)) && permissions.has('pages_read_engagement')) {
        try {
          const detail = await vault.json(`https://graph.facebook.com/${metaVersion()}/${id}?fields=instagram_business_account{id,username,name}`, { token: page.token });
          const ig = detail.instagram_business_account;
          if (ig && /^\d+$/.test(String(ig.id)) && ig.username) page.instagram = { id: String(ig.id), username: String(ig.username), name: String(ig.name || ig.username) };
        } catch { page.instagramError = 'Instagram discovery was denied. Check the linked professional account and Instagram permissions.'; }
      } else page.instagramError = 'Grant instagram_basic, instagram_content_publish and pages_read_engagement to connect the linked Instagram account.';
      pages.push(page);
    }
    const next = result.paging?.cursors?.after;
    if (!result.paging?.next || !next || next === after) break;
    after = next;
    if (i === 19) throw new Error('Too many Pages returned. Authorize a smaller selection of Pages and try again.');
  }
  if (!pages.length) throw new Error('No authorized Pages found. Select your Pages during Facebook sign-in and check that you can create Page content.');
  const id = attemptId || randomBytes(24).toString('hex');
  const attempt = attemptId ? metaAttempt(vault, id) : { platform: 'meta', createdAt: Date.now() };
  Object.assign(attempt, { status: 'selecting', pages, permissions: [...permissions], expiresAt: Number(tokens.expires_in) > 0 ? Date.now() + Number(tokens.expires_in) * 1000 : undefined });
  // Instagram insights specifically require a User token. Keep it encrypted only
  // when the user granted insights; publishing continues to use the Page token.
  if (permissions.has('instagram_manage_insights')) attempt.insightsToken = token;
  delete attempt.clientSecret;
  remember(vault, id, attempt);
  return { attemptId: id, status: 'selecting', pages: pages.map(publicPage) };
}

export function metaSelection(vault, id) {
  const attempt = metaAttempt(vault, id, 'selecting');
  return { attemptId: id, pages: attempt.pages.map(publicPage) };
}
export async function finishMetaOAuth(vault, params) {
  const id = params.get('state'), attempt = metaAttempt(vault, id, 'waiting');
  attempt.status = 'connecting';
  try {
    if (params.get('error') || !params.get('code')) throw new Error('Facebook sign-in was cancelled. No connection was added.');
    const query = new URLSearchParams({ client_id: attempt.clientId, client_secret: attempt.clientSecret, redirect_uri: attempt.redirect, code: params.get('code') });
    const first = await vault.json(`https://graph.facebook.com/${metaVersion()}/oauth/access_token?${query}`);
    if (!first.access_token) throw new Error('Meta did not grant an access token.');
    const exchange = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: attempt.clientId, client_secret: attempt.clientSecret, fb_exchange_token: first.access_token });
    const tokens = await vault.json(`https://graph.facebook.com/${metaVersion()}/oauth/access_token?${exchange}`);
    if (!tokens.access_token) throw new Error('Meta could not create a long-lived authorization. Try sign-in again.');
    await discoverMetaPages(vault, tokens.access_token, tokens, id);
  } catch (error) { attempt.status = 'failed'; attempt.error = error.message; delete attempt.pages; throw error; }
  finally { delete attempt.clientSecret; }
}

export async function connectMetaPage(vault, input) {
  const attempt = metaAttempt(vault, input.attemptId, 'selecting');
  const page = attempt.pages.find(p => p.id === String(input.pageId));
  if (!page) throw new Error('Choose a Page returned by this sign-in.');
  if (input.facebook !== true && input.instagram !== true) throw new Error('Select Facebook, Instagram, or both.');
  if (input.facebook === true && !page.canPublish) throw new Error('This Page needs CREATE_CONTENT access and pages_manage_posts, pages_read_engagement and pages_show_list permissions. Sign in again and grant publishing access.');
  if (input.instagram === true && !page.instagram) throw new Error('Link a Business or Creator Instagram account to this Page and grant Instagram publishing permissions first.');
  attempt.status = 'saving';
  try {
    const verified = await vault.json(`https://graph.facebook.com/${metaVersion()}/${page.id}?fields=id,name${input.instagram === true ? ',instagram_business_account{id,username,name}' : ''}`, { token: page.token });
    if (String(verified.id) !== page.id || !verified.name) throw new Error('Meta could not verify the selected Page. No accounts were saved.');
    if (input.instagram === true && String(verified.instagram_business_account?.id) !== page.instagram.id) throw new Error('The linked Instagram account changed. Discover your Pages again.');
    const common = { active: true, mode: 'api', verifiedAt: new Date().toISOString(), expiresAt: attempt.expiresAt, permissions: attempt.permissions };
    const candidates = [];
    if (input.facebook === true) candidates.push({ ...common, platform: 'facebook', name: String(verified.name), remoteId: page.id, profileUrl: `https://www.facebook.com/${page.id}`, destinationType: 'Facebook Page', credentials: { FACEBOOK_PAGE_ID: page.id, FACEBOOK_PAGE_ACCESS_TOKEN: page.token } });
    if (input.instagram === true) {
      const ig = verified.instagram_business_account;
      if (!ig.username) throw new Error('Instagram did not verify the professional account username.');
      candidates.push({ ...common, platform: 'instagram', name: String(ig.name || ig.username), username: String(ig.username), remoteId: page.instagram.id, parentPage: { id: page.id, name: String(verified.name) }, profileUrl: `https://www.instagram.com/${encodeURIComponent(ig.username)}/`, destinationType: 'Instagram professional', ...(attempt.insightsToken ? { analyticsToken: attempt.insightsToken } : {}), credentials: { INSTAGRAM_USER_ID: page.instagram.id, INSTAGRAM_ACCESS_TOKEN: page.token, INSTAGRAM_LOGIN: 'facebook' } });
    }
    const priorAccounts = structuredClone(vault.state.accounts);
    for (const next of candidates) {
      const prior = vault.state.accounts.find(a => a.platform === next.platform && !a.provider && a.remoteId === next.remoteId);
      next.id = prior?.id || randomUUID();
      for (const account of vault.state.accounts) if (account.platform === next.platform) account.active = false;
      vault.state.accounts = vault.state.accounts.filter(a => a.id !== next.id); vault.state.accounts.push(next);
    }
    try { await vault.save(); } catch (error) { vault.state.accounts = priorAccounts; throw error; }
    attempt.status = 'connected'; delete attempt.pages; delete attempt.insightsToken;
    return vault.summary();
  } catch (error) { attempt.status = 'selecting'; throw error; }
}
