const { app, BrowserWindow, Menu, shell, session, net } = require('electron');
const path = require('path'), fs = require('fs');
// Selbst-Update: beim Start die neueste Version von der Webseite holen (dauert max. 5 s).
// Ohne Internet startet die zuletzt geladene oder die mitgelieferte Version.
const LIVE = 'https://null-puls.github.io/Master/desktop.html';
async function pagePath() {
  const dir = path.join(app.getPath('userData'), 'live'), file = path.join(dir, 'index.html');
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
    const r = await net.fetch(LIVE + '?t=' + Date.now(), { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
    if (r.ok) { const html = await r.text(); if (html.length > 100000 && html.includes('id="src-worker"')) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + '.tmp', html); fs.renameSync(file + '.tmp', file); } }
  } catch (e) {}
  return fs.existsSync(file) ? file : path.join(__dirname, 'index.html');
}
app.setAppUserModelId('de.nullpuls.master');
async function create() {
  const win = new BrowserWindow({
    width: 1320, height: 900, minWidth: 380, minHeight: 500, title: 'NullPuls Master',
    icon: path.join(__dirname, 'icon.png'), backgroundColor: '#0b1220', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(await pagePath());
  // links open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // downloads: ask where to save, start in the Music folder
  session.defaultSession.on('will-download', (e, item) => {
    item.setSaveDialogOptions({ title: 'Master speichern', defaultPath: path.join(app.getPath('music'), item.getFilename()) });
  });
}
app.whenReady().then(create);
app.on('window-all-closed', () => app.quit());
