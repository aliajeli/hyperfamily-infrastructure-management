const { app, BrowserWindow, dialog } = require('electron'); const path = require('node:path'); const fs = require('node:fs');
function createWindow() {
 const win = new BrowserWindow({width:1500,height:940,minWidth:1120,minHeight:720,backgroundColor:'#f5f7f9',title:'HyperFamily Infrastructure',autoHideMenuBar:true,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
 const index=path.join(__dirname,'..','dist','index.html');
 if(fs.existsSync(index)) win.loadFile(index); else dialog.showErrorBox('Application files missing','The demo UI build was not found. Reinstall the application.');
}
app.whenReady().then(()=>{createWindow();app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});