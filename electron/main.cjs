const { app, BrowserWindow, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { autoUpdater } = require('electron-updater');

let mainWindow;
let updateCheckTimer;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.allowPrerelease = true;
autoUpdater.channel = 'develop';

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500, height: 940, minWidth: 1120, minHeight: 720,
    backgroundColor: '#f5f7f9', title: 'HyperFamily Infrastructure',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  const index = path.join(__dirname, '..', 'dist', 'index.html');
  if (fs.existsSync(index)) mainWindow.loadFile(index);
  else dialog.showErrorBox('Application files missing', 'The application UI was not found. Reinstall HyperFamily Infrastructure.');
}

function configureAutoUpdates() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  autoUpdater.on('error', error => console.warn('[Updater] Update failed:', error.message));
  autoUpdater.on('update-available', info => console.info('[Updater] Update available:', info.version));
  autoUpdater.on('update-not-available', info => console.info('[Updater] Up to date:', info.version));
  autoUpdater.on('update-downloaded', async info => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'info', title: 'HyperFamily update ready',
      message: `Version ${info.version} has been downloaded.`,
      detail: 'Restart HyperFamily now to install the update. Your local demo data is preserved.',
      buttons: ['Restart and install', 'Later'], defaultId: 0, cancelId: 1, noLink: true
    });
    if (result.response === 0) autoUpdater.quitAndInstall(false, true);
  });
  const checkForUpdates = () => autoUpdater.checkForUpdates().catch(error => console.warn('[Updater] Check failed:', error.message));
  setTimeout(checkForUpdates, 10000);
  // Also discover releases while the app remains open; a failed/offline check is retried later.
  updateCheckTimer = setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
}

app.whenReady().then(() => {
  createWindow();
  configureAutoUpdates();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { if (updateCheckTimer) clearInterval(updateCheckTimer); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
