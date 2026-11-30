(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const names = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', x: 'X', threads: 'Threads', bluesky: 'Bluesky' };
  const count = value => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—';
  const initials = account => esc((account.name || names[account.platform] || '?').slice(0, 2).toUpperCase());
  const link = (url, title) => { try { const target = new URL(url); return target.protocol === 'https:' && !target.username && !target.password ? `<a href="${esc(target.href)}" target="_blank" rel="noopener noreferrer">${esc(title)} ↗</a>` : esc(title); } catch { return esc(title); } };
  function accountCards(accounts, actions = true) {
    if (!accounts.length) return '<div class="connections-empty"><span>◎</span><h3>Bring your channels together.</h3><p>Add a Facebook Page, Instagram account or another channel to get started.</p></div>';
    return accounts.map(a => {
      const ready = !a.needsReconnect && !a.expired && a.mode !== 'browser';
      return `<article class="social-account"><div class="social-account-top"><span class="social-avatar ${esc(a.platform)}">${initials(a)}</span><span class="social-pill ${ready ? 'ready' : ''}">${a.expired || a.needsReconnect ? 'Reconnect needed' : a.mode === 'browser' ? 'Manual posting' : a.active ? 'Auto-post ready' : 'Saved account'}</span></div><h2>${esc(a.name)}</h2><p>${esc(a.destinationType || names[a.platform] || a.platform)}${a.username ? ' · @' + esc(a.username) : ''}</p>${a.remoteId ? `<p class="social-identity">Account ID: ${esc(a.remoteId)}</p>` : ''}${a.parentPage ? `<p class="muted">Linked Page: ${esc(a.parentPage.name)}</p>` : ''}<p class="muted">${a.mode === 'browser' ? 'Browser sign-in · finish posting manually' : a.provider ? esc(a.provider) + ' managed connection' : 'Verified direct API connection'}${a.expiresAt ? ' · Authorization until ' + esc(new Date(a.expiresAt).toLocaleDateString()) : ''}</p>${a.profileUrl ? `<p>${link(a.profileUrl, 'View account')}</p>` : ''}<div class="social-account-actions">${actions ? `${a.active ? '<span class="account-active">Active destination</span>' : !a.needsReconnect ? `<button class="button secondary small" data-activate="${esc(a.id)}">Use account</button>` : ''}<button class="button secondary small" data-remove="${esc(a.id)}">Remove</button>` : `<button class="button secondary small" data-dashboard-account="${esc(a.id)}">View statistics</button>`}</div></article>`;
    }).join('');
  }
  let api, snapshot, timer, loading = false;
  function renderDashboard(data) {
    snapshot = data;
    const selected = $('dashboard-account').value, accounts = data.accounts || [];
    $('dashboard-account').innerHTML = '<option value="all">All accounts · combined</option>' + accounts.map(a => `<option value="${esc(a.id)}">${esc(names[a.platform] || a.platform)} · ${esc(a.name)}${a.username ? ' (@' + esc(a.username) + ')' : ''}</option>`).join('');
    $('dashboard-account').value = accounts.some(a => a.id === selected) ? selected : 'all';
    const account = accounts.find(a => a.id === $('dashboard-account').value), rows = account ? [account] : accounts;
    $('dashboard-refresh').disabled = Boolean(data.refreshing);
    $('dashboard-working').hidden = !data.refreshing;
    $('dashboard-state').textContent = data.refreshing ? 'Refreshing account statistics…' : data.lastStarted ? 'Last refresh started ' + new Date(data.lastStarted).toLocaleString() + ' · refresh limited to once a minute' : 'Statistics have not been refreshed yet.';
    $('dashboard-scope').textContent = data.scope || '';
    $('dashboard-note').textContent = data.note || '';
    const metrics = account?.metrics || (account ? {} : data.combined || {});
    $('dashboard-metrics').innerHTML = ['views', 'likes', 'comments', 'shares'].map(key => {
      const metric = metrics[key], coverage = account ? `${metric?.measured || 0} / ${metric?.total || 0} sampled posts` : `${metric?.accounts || 0} / ${metric?.totalAccounts || accounts.length} accounts reporting`;
      return `<article><span>${key === 'views' ? 'Views / plays' : key[0].toUpperCase() + key.slice(1)}</span><strong>${count(metric?.value)}</strong><small>${esc(coverage)}${account?.stale ? ' · stale' : ''}</small></article>`;
    }).join('');
    let html = account ? `<div class="social-detail-heading"><div><h2>${esc(account.name)}</h2><p>${esc(names[account.platform])}${account.username ? ' · @' + esc(account.username) : ''}${account.active ? ' · Active destination' : ''}</p></div>${account.audience !== undefined ? `<div><strong>${count(account.audience)}</strong><small>${esc(account.audienceLabel || 'Audience unavailable')}</small></div>` : ''}</div><p class="${account.status === 'unavailable' ? 'form-error' : 'muted'}">${esc(account.message || '')}${account.updatedAt ? ' · Updated ' + esc(new Date(account.updatedAt).toLocaleString()) : ''}</p>` : `<h2>All your accounts</h2><div class="social-account-grid">${accountCards(accounts, false)}</div>`;
    const posts = rows.flatMap(a => (a.posts || []).map(post => ({ ...post, account: a }))).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    html += `<h2>${account ? 'Recent videos & Reels' : 'Recent posts across accounts'}</h2>${posts.length ? `<div class="social-table-wrap"><table class="social-table"><thead><tr><th>Post</th><th>Account</th><th>Views / plays</th><th>Likes</th><th>Comments</th><th>Shares</th></tr></thead><tbody>${posts.map(post => `<tr><td>${link(post.url, post.title || post.id)}<small>${post.at ? esc(new Date(post.at).toLocaleDateString()) : ''}${post.account.stale ? ' · stale' : ''}</small></td><td>${esc(names[post.account.platform])}<small>${esc(post.account.name)}</small></td>${['views', 'likes', 'comments', 'shares'].map(key => `<td>${count(post[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<div class="connections-empty"><h3>No post statistics available yet.</h3><p>Connect an API account and refresh. Read permissions, private posts and platform delays can affect what is available.</p></div>'}`;
    $('dashboard-content').innerHTML = html;
  }
  async function loadDashboard(refresh = false) {
    if (loading) return; loading = true; clearTimeout(timer);
    try {
      const data = await api(refresh ? '/api/social/dashboard/refresh' : '/api/social/dashboard', refresh ? 'POST' : 'GET', refresh ? {} : undefined);
      renderDashboard(data);
      if (data.refreshing && !$('dashboard-page').hidden) timer = setTimeout(() => loadDashboard(), 1800);
    } catch (error) { $('dashboard-state').textContent = error.message; $('dashboard-working').hidden = true; $('dashboard-refresh').disabled = false; }
    finally { loading = false; }
  }
  window.ClipmaxSocial = { accountCards, loadDashboard, init(request) {
    api = request;
    $('dashboard-account').addEventListener('change', () => { if (snapshot) renderDashboard(snapshot); });
    $('dashboard-content').addEventListener('click', event => { const button = event.target.closest('[data-dashboard-account]'); if (button && snapshot) { $('dashboard-account').value = button.dataset.dashboardAccount; renderDashboard(snapshot); } });
    $('dashboard-refresh').addEventListener('click', () => loadDashboard(true));
  } };
})();
