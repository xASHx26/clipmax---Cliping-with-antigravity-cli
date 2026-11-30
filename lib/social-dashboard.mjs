import { metaVersion } from './meta-connections.mjs';

const LIMIT = 20, TTL = 60000;
const number = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const metricKeys = ['views', 'likes', 'comments', 'shares'];
export function totalMetrics(posts) {
  return Object.fromEntries(metricKeys.map(key => {
    const values = posts.map(post => number(post[key])).filter(value => value !== null);
    return [key, { value: values.length ? values.reduce((a, b) => a + b, 0) : posts.length ? null : 0, measured: values.length, total: posts.length }];
  }));
}
export function combinedMetrics(accounts) {
  const rows = accounts.filter(a => a.metrics && !a.stale && ['ready', 'partial'].includes(a.status));
  return Object.fromEntries(metricKeys.map(key => {
    const available = rows.map(row => row.metrics[key]).filter(metric => metric?.value !== null && metric?.value !== undefined);
    return [key, { value: available.length ? available.reduce((sum, metric) => sum + metric.value, 0) : null,
      accounts: available.length, totalAccounts: accounts.length, measured: available.reduce((sum, metric) => sum + metric.measured, 0), total: rows.reduce((sum, row) => sum + row.posts.length, 0) }];
  }));
}
async function pool(values, count, fn) {
  const results = new Array(values.length); let index = 0;
  await Promise.all(Array.from({ length: Math.min(count, values.length) }, async () => { while (index < values.length) { const i = index++; results[i] = await fn(values[i]); } }));
  return results;
}
const insight = (data, key) => { const row = data?.data?.find(row => row.name === key); return row?.values?.[0]?.value ?? row?.total_value?.value; };
const component = (value, key) => typeof value === 'object' && value !== null ? number(value[key] ?? value[key.toUpperCase()]) : null;

export class SocialDashboard {
  constructor(vault) { this.vault = vault; this.cache = new Map(); this.inflight = null; this.lastStarted = 0; }
  snapshot() {
    const accounts = this.vault.summary().accounts.map(account => {
      const cached = this.cache.get(account.id);
      const row = cached?.identity === this.identity(account) ? cached : null;
      return { ...account, ...(row?.data || { status: 'waiting', message: 'Refresh to load platform statistics.', posts: [] }) };
    });
    return { refreshing: Boolean(this.inflight), lastStarted: this.lastStarted || null, scope: `Latest ${LIMIT} videos or Reels per account; lifetime counters on those posts.`,
      note: 'Platforms count views differently. Totals are not unique people. Missing permissions or hidden statistics appear as unavailable. Stale account statistics are excluded from combined totals.', accounts, combined: combinedMetrics(accounts) };
  }
  identity(account) { return JSON.stringify([account?.remoteId, account?.verifiedAt, account?.mode, account?.provider, account?.expiresAt, account?.needsReconnect]); }
  refresh() {
    if (this.inflight || Date.now() - this.lastStarted < TTL) return this.snapshot();
    this.lastStarted = Date.now();
    this.inflight = pool([...this.vault.state.accounts], 2, async account => {
      const identity = this.identity(this.vault.summary().accounts.find(a => a.id === account.id));
      const old = this.cache.get(account.id);
      try {
        if (account.mode === 'browser' || account.provider) { this.cache.set(account.id, { identity, data: { status: 'unavailable', message: account.mode === 'browser' ? 'Manual browser connections do not grant statistics access.' : 'Statistics are not available through this managed connection. Connect a direct API account for dashboard metrics.', posts: [] } }); return; }
        await this.vault.refreshAccount(account);
        const data = await this.readAccount(account);
        if (!this.vault.state.accounts.includes(account)) return;
        this.cache.set(account.id, { identity: this.identity(this.vault.summary().accounts.find(a => a.id === account.id)), data: { ...data, updatedAt: new Date().toISOString(), status: data.partial ? 'partial' : 'ready', metrics: totalMetrics(data.posts) } });
      } catch {
        if (!this.vault.state.accounts.includes(account)) return;
        this.cache.set(account.id, { identity, data: { ...(old?.identity === identity ? old.data : { posts: [] }), stale: true, status: 'unavailable', message: account.platform === 'tiktok' ? 'TikTok statistics need video.list access. Reconnect with the optional dashboard permissions enabled in your approved app. Previously loaded values, if shown, are stale.' : 'Statistics could not be refreshed. Check sign-in, read permissions and platform limits in Connections. Previously loaded values, if shown, are stale.' } });
      }
    }).catch(() => {}).finally(() => { this.inflight = null; const ids = new Set(this.vault.state.accounts.map(a => a.id)); for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id); });
    return this.snapshot();
  }
  async readAccount(account) {
    const json = (url, options) => this.vault.json(url, options);
    const credentials = account.credentials || {};
    if (account.platform === 'youtube') {
      const token = credentials.YOUTUBE_ACCESS_TOKEN;
      const channel = (await json('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true', { token })).items?.find(value => value.id === account.remoteId);
      if (!channel) throw new Error('Channel identity mismatch.');
      const playlist = channel.contentDetails?.relatedPlaylists?.uploads;
      if (!playlist) throw new Error('No uploads playlist.');
      const uploads = await json(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(playlist)}&maxResults=${LIMIT}`, { token });
      if (!Array.isArray(uploads.items)) throw new Error('Uploads response was incomplete.');
      const ids = (uploads.items || []).map(value => value.contentDetails?.videoId).filter(Boolean);
      const videos = ids.length ? (await json(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(','))}`, { token })).items || [] : [];
      const posts = videos.filter(value => value.snippet?.channelId === account.remoteId).map(value => ({ id: value.id, title: value.snippet.title, at: value.snippet.publishedAt, url: `https://www.youtube.com/watch?v=${encodeURIComponent(value.id)}`, views: number(value.statistics?.viewCount), likes: number(value.statistics?.likeCount), comments: number(value.statistics?.commentCount), shares: null }));
      return { posts, audience: channel.statistics?.hiddenSubscriberCount ? null : number(channel.statistics?.subscriberCount), audienceLabel: 'Subscribers (YouTube may round this count)', partial: posts.length !== ids.length, message: posts.length !== ids.length ? 'Some uploaded videos are unavailable or deleted.' : '' };
    }
    if (account.platform === 'tiktok') {
      const token = credentials.TIKTOK_ACCESS_TOKEN;
      const identity = (await json('https://open.tiktokapis.com/v2/user/info/?fields=open_id', { token })).data?.user;
      if (identity?.open_id !== account.remoteId) throw new Error('TikTok identity mismatch.');
      const data = await json('https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time,view_count,like_count,comment_count,share_count,share_url', { token, method: 'POST', body: { max_count: LIMIT } });
      if (!Array.isArray(data.data?.videos)) throw new Error('TikTok video response was incomplete.');
      const posts = (data.data?.videos || []).slice(0, LIMIT).map(value => ({ id: value.id, title: value.title, at: new Date(value.create_time * 1000).toISOString(), url: value.share_url, views: number(value.view_count), likes: number(value.like_count), comments: number(value.comment_count), shares: number(value.share_count) }));
      let audience = null;
      try { audience = number((await json('https://open.tiktokapis.com/v2/user/info/?fields=follower_count', { token })).data?.user?.follower_count); } catch { /* Optional user.info.stats grant. */ }
      return { posts, message: 'Public TikTok videos only. Requires the optional video.list permission.', audience, audienceLabel: 'Followers' };
    }
    const base = `https://${account.platform === 'instagram' && credentials.INSTAGRAM_LOGIN !== 'facebook' ? 'graph.instagram.com' : 'graph.facebook.com'}/${metaVersion()}`;
    const id = encodeURIComponent(account.remoteId);
    if (account.platform === 'instagram') {
      const token = credentials.INSTAGRAM_ACCESS_TOKEN;
      let profile;
      try { profile = await json(`${base}/${id}?fields=id,username,followers_count`, { token }); }
      catch { profile = await json(`${base}/${id}?fields=id,username`, { token }); }
      if (String(profile.id) !== account.remoteId) throw new Error('Instagram identity mismatch.');
      const media = await json(`${base}/${id}/media?fields=id,caption,timestamp,permalink,like_count,comments_count,media_type,media_product_type&limit=100`, { token });
      if (!Array.isArray(media.data)) throw new Error('Instagram media response was incomplete.');
      // The API returns reverse chronological media. Do not label a mixed photo feed as a full account/video total.
      const videos = (media.data || []).filter(value => value.media_type === 'VIDEO').slice(0, LIMIT);
      let partial = Boolean(media.paging?.next && videos.length < LIMIT);
      const posts = await pool(videos, 3, async value => {
        let views = null, shares = null;
        try { const stats = await json(`${base}/${encodeURIComponent(value.id)}/insights?metric=views,shares`, { token: account.analyticsToken || token }); views = number(insight(stats, 'views')); shares = number(insight(stats, 'shares')); }
        catch { partial = true; }
        return { id: value.id, title: String(value.caption || 'Instagram Reel').slice(0, 160), at: value.timestamp, url: value.permalink, views, likes: number(value.like_count), comments: number(value.comments_count), shares };
      });
      return { posts, audience: number(profile.followers_count), audienceLabel: 'Followers', partial, message: partial ? 'Some insights are unavailable. Instagram insights permission may be missing; sample uses videos among the latest 100 media items.' : 'Videos among the latest 100 media items. Hidden likes remain unavailable.' };
    }
    if (account.platform === 'facebook') {
      const token = credentials.FACEBOOK_PAGE_ACCESS_TOKEN;
      const profile = await json(`${base}/${id}?fields=id,name`, { token });
      if (String(profile.id) !== account.remoteId) throw new Error('Page identity mismatch.');
      const reels = await json(`${base}/${id}/video_reels?fields=id,title,description,created_time&limit=${LIMIT}`, { token });
      if (!Array.isArray(reels.data)) throw new Error('Facebook Reels response was incomplete.');
      let partial = false, audience = null;
      try { audience = number((await json(`${base}/${id}?fields=followers_count`, { token })).followers_count); } catch { /* Optional Page audience field. */ }
      const posts = await pool((reels.data || []).slice(0, LIMIT), 3, async value => {
        let views = null, likes = null, comments = null, shares = null;
        try {
          const stats = await json(`${base}/${encodeURIComponent(value.id)}/video_insights?metric=fb_reels_total_plays,post_video_likes_by_reaction_type,post_video_social_actions&period=lifetime`, { token });
          views = number(insight(stats, 'fb_reels_total_plays'));
          const reactions = insight(stats, 'post_video_likes_by_reaction_type'), actions = insight(stats, 'post_video_social_actions');
          likes = component(reactions, 'like'); comments = component(actions, 'comment'); shares = component(actions, 'share');
        } catch { partial = true; }
        return { id: value.id, title: value.title || value.description || 'Facebook Reel', at: value.created_time, url: `https://www.facebook.com/reel/${encodeURIComponent(value.id)}`, views, likes, comments, shares };
      });
      return { posts, audience, audienceLabel: 'Followers', partial, message: 'Facebook views are Reel plays including replays. Likes exclude other reactions. Insights require read_insights, pages_manage_engagement and the Page ANALYZE task.' };
    }
    throw new Error('Statistics unavailable for this platform.');
  }
}
