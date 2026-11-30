const SUCCESS = 'https://www.facebook.com/connect/login_success.html';
function metaAuthRequest(value) {
  const url = new URL(value);
  if (url.origin !== 'https://www.facebook.com' || !/^\/v\d+\.\d+\/dialog\/oauth$/.test(url.pathname) || url.username || url.password || url.searchParams.get('redirect_uri') !== SUCCESS || url.searchParams.get('response_type') !== 'code' || !/^[a-f0-9]{48}$/.test(url.searchParams.get('state') || '')) throw new Error('Unsupported Meta sign-in address.');
  return { url: url.href, state: url.searchParams.get('state') };
}
function metaAuthCallback(value, state) {
  const url = new URL(value);
  if (url.origin !== 'https://www.facebook.com' || url.pathname !== '/connect/login_success.html' || url.username || url.password) return null;
  if (url.searchParams.get('state') !== state) throw new Error('Meta sign-in state did not match. Start again from Clipmax.');
  return { state, code: url.searchParams.get('code') || '', error: url.searchParams.get('error') || '' };
}
function openMetaAuth({ BrowserWindow, parent, value, complete }) {
  const request = metaAuthRequest(value);
  // An in-memory, isolated session keeps social login cookies out of the app renderer.
  const auth = new BrowserWindow({ parent, width: 640, height: 820, title: 'Connect Facebook & Instagram', autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: `meta-auth-${request.state}`, devTools: false } });
  auth.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  auth.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let finished = false;
  const finish = async input => { if (finished) return; finished = true; try { await complete(input); } finally { if (!auth.isDestroyed()) auth.close(); } };
  const navigate = (event, value) => {
    try {
      const callback = metaAuthCallback(value, request.state);
      if (callback) { event.preventDefault(); finish(callback).catch(() => {}); return; }
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !['www.facebook.com', 'facebook.com', 'm.facebook.com'].includes(url.hostname)) event.preventDefault();
    } catch { event.preventDefault(); finish({ state: request.state, error: 'invalid_callback' }).catch(() => {}); }
  };
  auth.webContents.on('will-redirect', navigate); auth.webContents.on('will-navigate', navigate);
  auth.on('closed', () => { if (!finished) finish({ state: request.state, error: 'access_denied' }).catch(() => {}); });
  auth.loadURL(request.url).catch(() => finish({ state: request.state, error: 'load_failed' }).catch(() => {}));
  return { opened: true };
}
module.exports = { metaAuthRequest, metaAuthCallback, openMetaAuth };
