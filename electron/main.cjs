const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { autoUpdater } = require('electron-updater');
const { createDatabase } = require('./database.cjs');

let database;

const CHANNELS = ['main', 'beta', 'develop'];
const CHECK_INTERVAL = 60 * 60 * 1000;
let mainWindow, timer, settings = { channel: 'develop', autoCheck: true }, checking = false, downloaded = false, updateAvailable = false, updateSizeBytes = 0;
const settingsPath = () => path.join(app.getPath('userData'), 'updater-settings.json');
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    if (CHANNELS.includes(saved.channel)) settings.channel = saved.channel;
    settings.autoCheck = saved.autoCheck !== false;
  } catch {}
}
function saveSettings() { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8'); }
function emit(state, extra = {}) { mainWindow?.webContents.send('updates:status', { state, ...extra }); }
function configureChannel(channel) {
  if (!CHANNELS.includes(channel)) throw new Error('Invalid update channel.');
  settings.channel = channel;
  updateAvailable = false;
  updateSizeBytes = 0;
  autoUpdater.channel = channel;
  autoUpdater.allowPrerelease = channel !== 'main';
  autoUpdater.allowDowngrade = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
}
async function checkUpdates() {
  if (app.getVersion().includes('-webtest.')) {
    emit('unsupported', { message: 'Automatic updates are disabled in the web migration test build.' });
    return false;
  }
  if (!app.isPackaged || process.platform !== 'win32') {
    emit('unsupported', { message: 'Updates are available only in the packaged Windows application.' });
    return false;
  }
  if (checking || downloaded) return false;
  checking = true; emit('checking', { channel: settings.channel });
  try {
    await autoUpdater.checkForUpdates();
    return true;
  } catch (error) {
    checking = false;
    emit('error', { message: error.message });
    return false;
  }
}
autoUpdater.on('checking-for-update', () => emit('checking'));
autoUpdater.on('update-available', info => { checking = false; updateAvailable = true; updateSizeBytes = Array.isArray(info.files) ? info.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0) : 0; emit('available', { version: info.version, totalBytes: updateSizeBytes, transferredBytes: 0, remainingBytes: updateSizeBytes }); });
autoUpdater.on('update-not-available', info => { checking = false; updateAvailable = false; emit('current', { version: info.version }); });
autoUpdater.on('download-progress', progress => { const transferredBytes = Number(progress.transferred) || 0; const totalBytes = Number(progress.total) || updateSizeBytes || 0; updateSizeBytes = totalBytes || updateSizeBytes; emit('downloading', { percent: Math.round(progress.percent), transferredBytes, totalBytes, remainingBytes: Math.max(0, totalBytes - transferredBytes), bytesPerSecond: Number(progress.bytesPerSecond) || 0 }); });
autoUpdater.on('update-downloaded', info => { checking = false; downloaded = true; updateAvailable = false; emit('downloaded', { version: info.version, percent: 100, transferredBytes: updateSizeBytes, totalBytes: updateSizeBytes, remainingBytes: 0 }); });
autoUpdater.on('error', error => { checking = false; emit('error', { message: error.message }); console.warn('[Updater]', error.message); });

ipcMain.handle('updates:get-settings', () => ({ ...settings, intervalMinutes: 60, version: app.getVersion(), supported: app.isPackaged && process.platform === 'win32' }));
ipcMain.handle('updates:set-channel', async (_, channel) => {
  if (checking || downloaded) throw new Error('Wait for the current update operation to finish before changing channels.');
  configureChannel(channel); saveSettings(); emit('idle', { channel });
  if (app.isPackaged) await checkUpdates();
  return settings.channel;
});
ipcMain.handle('updates:set-auto', (_, enabled) => {
  settings.autoCheck = !!enabled; saveSettings();
  if (timer) clearInterval(timer);
  timer = settings.autoCheck ? setInterval(checkUpdates, CHECK_INTERVAL) : null;
  return settings.autoCheck;
});
ipcMain.handle('updates:check', async () => checkUpdates());
ipcMain.handle('updates:download', async () => {
  if (!app.isPackaged || !updateAvailable || checking || downloaded) return false;
  try { checking = true; emit('downloading', { percent: 0, transferredBytes: 0, totalBytes: updateSizeBytes, remainingBytes: updateSizeBytes }); await autoUpdater.downloadUpdate(); return true; }
  catch (error) { checking = false; emit('error', { message: error.message }); throw error; }
});
ipcMain.handle('updates:install', () => { if (downloaded) autoUpdater.quitAndInstall(false, true); });


function assertDatabaseSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Untrusted renderer attempted to access the local database.');
  }
}
function registerDatabaseHandlers() {
  ipcMain.handle('db:branches:list', event => { assertDatabaseSender(event); return database.listBranches(); });
  ipcMain.handle('db:branches:save', (event, branch) => { assertDatabaseSender(event); return database.saveBranch(branch); });
  ipcMain.handle('db:branches:delete', (event, id) => { assertDatabaseSender(event); return database.deleteBranch(id); });
  ipcMain.handle('db:branches:reset', event => { assertDatabaseSender(event); return database.resetBranches(); });
  ipcMain.handle('db:branches:import-legacy', (event, records) => { assertDatabaseSender(event); return database.importLegacyBranches(records); });
  ipcMain.handle('db:devices:list', event => { assertDatabaseSender(event); return database.listDevices(); });
  ipcMain.handle('db:devices:save', (event, device) => { assertDatabaseSender(event); return database.saveDevice(device); });
  ipcMain.handle('db:devices:delete', (event, id) => { assertDatabaseSender(event); return database.deleteDevice(id); });
  ipcMain.handle('db:devices:import-legacy', (event, records) => { assertDatabaseSender(event); return database.importLegacyDevices(records); });
  ipcMain.handle('db:devices:reset', (event, records) => { assertDatabaseSender(event); return database.resetDevices(records); });
  ipcMain.handle('db:switch-ports:list', (event, deviceId) => { assertDatabaseSender(event); return database.listSwitchPorts(deviceId); });
  ipcMain.handle('db:switch-ports:save', (event, port) => { assertDatabaseSender(event); return database.saveSwitchPort(port); });
  ipcMain.handle('db:switch-ports:delete', (event, id) => { assertDatabaseSender(event); return database.deleteSwitchPort(id); });
  ipcMain.handle('db:status', event => { assertDatabaseSender(event); return database.getStatus(); });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500, height: 940, minWidth: 900, minHeight: 720,
    backgroundColor: '#f5f7f9', title: 'HyperFamily Infrastructure', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.cjs') }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL('http://127.0.0.1:4317/');
}
app.whenReady().then(async () => {
  try {
    database = createDatabase({
      databasePath: path.join(app.getPath('userData'), 'hyperfamily.sqlite'),
      migrationPath: path.join(app.getAppPath(), 'backend', 'db', 'migrations', '0001_core.sql')
    });
    registerDatabaseHandlers();
  } catch (error) {
    dialog.showErrorBox('Local database initialization failed', error.message || String(error));
    app.quit();
    return;
  }
  loadSettings(); configureChannel(settings.channel);
  try {
    process.env.HYPERFAMILY_HOST = '127.0.0.1';
    process.env.HYPERFAMILY_PORT = '4317';
    process.env.HYPERFAMILY_DATABASE_PATH = path.join(app.getPath('userData'), 'hyperfamily-web.sqlite');
    process.env.HYPERFAMILY_MIGRATIONS_DIR = path.join(app.getAppPath(), 'backend', 'db', 'migrations');
    process.env.HYPERFAMILY_WEB_ROOT = path.join(app.getAppPath(), 'dist');
    const backend = require(path.join(app.getAppPath(), 'backend-dist', 'main.js'));
    await backend.startBackend();
  } catch (error) {
    dialog.showErrorBox('Web backend startup failed', error.message || String(error));
    app.quit();
    return;
  }
  createWindow();
  if (app.isPackaged && process.platform === 'win32' && !app.getVersion().includes('-webtest.')) {
    if (settings.autoCheck) setTimeout(checkUpdates, 10000);
    if (settings.autoCheck) timer = setInterval(checkUpdates, CHECK_INTERVAL);
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { if (timer) clearInterval(timer); if (database) database.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
