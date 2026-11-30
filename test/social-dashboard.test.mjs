import test from 'node:test';
import assert from 'node:assert/strict';
import { Connections } from '../lib/connections.mjs';
import { SocialDashboard, totalMetrics, combinedMetrics } from '../lib/social-dashboard.mjs';
const reply = data => new Response(JSON.stringify(data));
test('combined statistics distinguish missing metrics, zeroes, partial coverage and stale accounts', () => {
  const posts = [{ views: 0, likes: 4, comments: null }, { views: null, likes: 6, comments: 0 }];
  const metrics = totalMetrics(posts);
  assert.deepEqual(metrics.views, { value: 0, measured: 1, total: 2 });
  assert.equal(metrics.shares.value, null); assert.equal(metrics.comments.value, 0);
  const accounts = [{ status: 'partial', posts, metrics }, { status: 'ready', posts: [{ likes: 50 }], metrics: totalMetrics([{ likes: 50 }]), stale: true }, { status: 'unavailable', posts: [] }];
  const combined = combinedMetrics(accounts);
  assert.equal(combined.likes.value, 10); assert.equal(combined.likes.accounts, 1); assert.equal(combined.likes.totalAccounts, 3);
  assert.equal(combined.shares.value, null); assert.equal(combined.views.value, 0);
});
test('YouTube dashboard reads the exact saved channel without switching active accounts or exposing credentials', async () => {
  const vault = new Connections('.', null, async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer yt-secret');
    if (url.includes('/channels?')) return reply({ items: [{ id: 'channel', statistics: { subscriberCount: '123', hiddenSubscriberCount: false }, contentDetails: { relatedPlaylists: { uploads: 'playlist' } } }] });
    if (url.includes('/playlistItems?')) return reply({ items: [{ contentDetails: { videoId: 'one' } }, { contentDetails: { videoId: 'two' } }] });
    return reply({ items: [{ id: 'one', snippet: { channelId: 'channel', title: 'First', publishedAt: '2026-11-01T00:00:00Z' }, statistics: { viewCount: '100', likeCount: '0' } }, { id: 'two', snippet: { channelId: 'other', title: 'Not this account' }, statistics: { viewCount: '99999' } }] });
  });
  vault.state.accounts = [{ id: 'a', platform: 'youtube', name: 'Saved channel', remoteId: 'channel', active: false, credentials: { YOUTUBE_ACCESS_TOKEN: 'yt-secret' } }];
  const dashboard = new SocialDashboard(vault);
  assert.equal(dashboard.refresh().refreshing, true); await dashboard.inflight;
  const data = dashboard.snapshot();
  assert.equal(data.accounts[0].active, false); assert.equal(data.accounts[0].audience, 123);
  assert.equal(data.accounts[0].posts.length, 1); assert.equal(data.combined.views.value, 100);
  assert.equal(data.combined.likes.value, 0); assert.equal(data.combined.comments.value, null);
  assert.equal(data.accounts[0].status, 'partial'); assert.ok(!JSON.stringify(data).includes('yt-secret'));
});
test('Instagram dashboard uses organic Instagram views and its insights User token without double-counting Facebook crossposts', async () => {
  const vault = new Connections('.', null, async (url, options) => {
    if (url.includes('/insights?')) { assert.equal(options.headers.Authorization, 'Bearer insights-secret'); assert.ok(!url.includes('total_views')); return reply({ data: [{ name: 'views', total_value: { value: 80 } }, { name: 'shares', values: [{ value: 2 }] }] }); }
    if (url.includes('/media?')) return reply({ data: [{ id: 'photo', media_type: 'IMAGE' }, { id: 'reel', media_type: 'VIDEO', like_count: 10, comments_count: 0, timestamp: '2026-11-01', permalink: 'https://www.instagram.com/reel/example/' }] });
    return reply({ id: '222', username: 'creator', followers_count: 90 });
  });
  vault.state.accounts = [{ id: 'ig', platform: 'instagram', remoteId: '222', name: 'Creator', analyticsToken: 'insights-secret', credentials: { INSTAGRAM_ACCESS_TOKEN: 'page-secret', INSTAGRAM_LOGIN: 'facebook' } }];
  const dashboard = new SocialDashboard(vault); dashboard.refresh(); await dashboard.inflight;
  const data = dashboard.snapshot(); assert.equal(data.accounts[0].posts.length, 1);
  assert.equal(data.combined.views.value, 80); assert.equal(data.combined.likes.value, 10); assert.equal(data.combined.comments.value, 0);
  assert.ok(!JSON.stringify(data).includes('secret'));
});
test('Facebook dashboard keeps likes separate from other reactions and reports Reel plays', async () => {
  const vault = new Connections('.', null, async url => {
    if (url.includes('/video_reels?')) return reply({ data: [{ id: 'reel', title: 'Example' }] });
    if (url.includes('/video_insights?')) return reply({ data: [{ name: 'fb_reels_total_plays', values: [{ value: 300 }] }, { name: 'post_video_likes_by_reaction_type', values: [{ value: { LIKE: 12, LOVE: 8 } }] }, { name: 'post_video_social_actions', values: [{ value: { COMMENT: 3, SHARE: 2 } }] }] });
    return reply({ id: '111', name: 'Page', followers_count: 40 });
  });
  vault.state.accounts = [{ id: 'fb', platform: 'facebook', remoteId: '111', name: 'Page', credentials: { FACEBOOK_PAGE_ACCESS_TOKEN: 'page-secret' } }];
  const dashboard = new SocialDashboard(vault); dashboard.refresh(); await dashboard.inflight;
  const data = dashboard.snapshot(); assert.equal(data.combined.views.value, 300); assert.equal(data.combined.likes.value, 12); assert.equal(data.combined.comments.value, 3); assert.equal(data.combined.shares.value, 2);
});
test('read permission failures retain accessible Instagram likes; managed/browser accounts never claim statistics access', async () => {
  const vault = new Connections('.', null, async url => {
    if (url.includes('/insights?')) return new Response(JSON.stringify({ error: { code: 200 } }), { status: 403 });
    if (url.includes('/media?')) return reply({ data: [{ id: 'r', media_type: 'VIDEO', like_count: 5, comments_count: 1 }] });
    return reply({ id: '222', followers_count: 50 });
  });
  vault.state.accounts = [{ id: 'ig', platform: 'instagram', name: 'Creator', remoteId: '222', credentials: { INSTAGRAM_ACCESS_TOKEN: 'token', INSTAGRAM_LOGIN: 'facebook' } }, { id: 'browser', platform: 'youtube', mode: 'browser', name: 'Manual' }, { id: 'managed', platform: 'linkedin', provider: 'upload-post', name: 'Managed' }];
  const dashboard = new SocialDashboard(vault); dashboard.refresh(); await dashboard.inflight;
  const data = dashboard.snapshot(); assert.equal(data.accounts[0].status, 'partial');
  assert.equal(data.combined.likes.value, 5); assert.equal(data.combined.views.value, null);
  assert.ok(data.accounts.slice(1).every(a => a.status === 'unavailable'));
});
test('refresh requests are coalesced and removed accounts disappear immediately', async () => {
  const vault = new Connections('.', null); vault.state.accounts = [{ id: 'a', platform: 'youtube', name: 'Channel', remoteId: 'channel', credentials: {} }];
  const dashboard = new SocialDashboard(vault); let release, calls = 0;
  dashboard.readAccount = async () => { calls++; await new Promise(resolve => { release = resolve; }); return { posts: [{ views: 2 }] }; };
  dashboard.refresh(); await new Promise(resolve => setImmediate(resolve)); dashboard.refresh(); assert.equal(calls, 1);
  vault.state.accounts = []; assert.equal(dashboard.snapshot().accounts.length, 0); release(); await dashboard.inflight;
  assert.equal(dashboard.cache.size, 0); assert.equal(dashboard.snapshot().combined.views.value, null);
});
test('failed refreshes exclude stale data from combined totals and never leak server errors', async () => {
  const vault = new Connections('.', null); vault.state.accounts = [{ id: 'a', platform: 'youtube', name: 'Channel', remoteId: 'channel', credentials: {} }];
  const dashboard = new SocialDashboard(vault); dashboard.readAccount = async () => ({ posts: [{ views: 2 }] });
  dashboard.refresh(); await dashboard.inflight; assert.equal(dashboard.snapshot().combined.views.value, 2);
  dashboard.lastStarted = 0; dashboard.readAccount = async () => { throw new Error('secret-token'); };
  dashboard.refresh(); await dashboard.inflight; const data = dashboard.snapshot();
  assert.equal(data.combined.views.value, null); assert.equal(data.accounts[0].metrics.views.value, 2); assert.equal(data.accounts[0].stale, true); assert.ok(!JSON.stringify(data).includes('secret-token'));
});
