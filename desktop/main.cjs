/**
 * Electron shell for the AI Test Agent.
 * Starts the local agent server (compiled to dist/) and shows its UI in a desktop window.
 *   npm run desktop      (builds TypeScript first)
 */
const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let server;

async function createWindow() {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'dist', 'src', 'ui', 'server.js')).href);
  const port = Number(process.env.UI_PORT || 5174);
  server = await mod.startUiServer(port);

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'AI Test Agent',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Reports open in their own window; anything outside the local server goes to the system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(server.url)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  await win.loadURL(server.url);
}

app.whenReady().then(createWindow).catch((err) => {
  console.error(err);
  app.quit();
});
app.on('window-all-closed', async () => {
  if (server) await server.close();
  app.quit();
});
