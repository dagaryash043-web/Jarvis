'use strict';

const path = require('node:path');
const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, ipcMain, clipboard, session, shell, safeStorage, Notification, powerSaveBlocker } = require('electron');

// Windows encrypts these for the signed-in user. Other accounts cannot read them.
const protect = {
  available: () => safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend())),
  encrypt: text => safeStorage.encryptString(text).toString('base64'),
  decrypt: data => safeStorage.decryptString(Buffer.from(data, 'base64'))
};
const createBackground = require('./background.cjs');
const createFinishNotice = require('./finish-notice.cjs');
const createRecentFolders = require('./recent-folders.cjs');

let mainWindow = null;
let sidePanel = null;
let serverHandle = null;
let background = null;
let notices = null;
let recent = null;
let savedSettings = {};
const startHidden = process.argv.includes('--hidden');
// The same command that Windows runs at sign-in.
const loginItem = { path: process.execPath, args: [...(app.isPackaged ? [] : [path.resolve(__dirname)]), '--hidden'] };
const canStartAtLogin = ['win32', 'darwin'].includes(process.platform);

function appOrigin() {
  if (!serverHandle) return null;
  try {
    return new URL(serverHandle.url).origin;
  } catch {
    return null;
  }
}

function isAppUrl(target) {
  const origin = appOrigin();
  if (!origin) return false;
  try {
    return new URL(target).origin === origin;
  } catch {
    return false;
  }
}

function openExternal(target) {
  if (!/^https?:\/\//i.test(String(target || ''))) return;
  shell.openExternal(target).catch(() => {});
}

function notifySchedule({id,failed,kind}) {
  const title = failed ? 'Scheduled task needs attention' : kind === 'reminder' ? 'Reminder due' : 'Scheduled result ready';
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('jarvis:schedule',{id,title});
  notices?.schedule({id,title,kind});
}

// After a click on a notice. The page gets an ID and looks up the rest itself.
function openTarget(target) {
  background.show();
  if (!target || !mainWindow || mainWindow.isDestroyed()) return;
  const send=()=>mainWindow?.webContents.send('jarvis:open',target);
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load',send); else send();
}

async function confirmTests({folder,command,executable,launcher,scripts,server,page,viewport,steps},{allowSession=false,testing=false}={}) {
  if(!mainWindow || mainWindow.isDestroyed())return false;
  if(background.away())background.notify('Jarvis needs your decision','A task wants to run a program. Open Jarvis to review it.');
  if(!background.visible())background.show();
  const answer=await dialog.showMessageBox(mainWindow,{
    type:'warning',title:server?'Test project app?':testing?'Run project tests?':'Run project command?',
    message:'Do you trust this code to run with your account permissions?',
    detail:['Programs can change files outside this folder, access accounts and use the network.',
      folder,command,executable,launcher,scripts && JSON.stringify(scripts,null,2),server,
      server && 'Test '+page+' on '+viewport+' and then stop the server. Form submissions can change app data.',
      steps?.join('\n')].filter(Boolean).join('\n\n'),
    buttons:['Cancel',server?'Start and test':testing?'Run tests':'Run command'],defaultId:0,cancelId:0,noLink:true,
    ...(allowSession && {checkboxChecked:false,
      checkboxLabel:'Let Muse run any command from this folder without asking until Auto-approve ends or I disconnect the folder'})
  });
  if(answer.response!==1)return false;
  return allowSession && answer.checkboxChecked?'session':true;
}

// An update replaces the program folder, so an installed Jarvis keeps its data
// elsewhere. Models can be many GB, which rules out the roaming profile.
function installedData() {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA;
  return base ? path.join(base, 'Jarvis', 'data') : path.join(app.getPath('userData'), 'data');
}

async function confirmWhatsApp(name,id,text) {
  const result=await dialog.showMessageBox({
    type:'question',title:'Send on WhatsApp?',message:'Send to '+name+' ('+id+')?',
    detail:text,buttons:['Cancel','Send message'],defaultId:0,cancelId:0,noLink:true
  });
  return result.response===1;
}

async function bootServer() {
  const { startServer } = await import('./server/index.js');
  const requestedPort = process.env.JARVIS_PORT === undefined ? 3214 : Number(process.env.JARVIS_PORT);
  const dataDir = process.env.JARVIS_DATA_DIR
    ? path.resolve(process.env.JARVIS_DATA_DIR)
    : app.isPackaged ? installedData() : path.join(__dirname, 'data');
  try {
    return await startServer({ port: requestedPort, dataDir, confirmTests, confirmWhatsApp, protect, schedules:{notify:notifySchedule}, preloadModel:!startHidden });
  } catch (error) {
    // A second copy of Jarvis (or another app) may already hold the default port.
    // Fall back to an ephemeral port unless the caller explicitly chose one.
    if (error && error.code === 'EADDRINUSE' && process.env.JARVIS_PORT === undefined) {
      return startServer({ port: 0, dataDir, confirmTests, confirmWhatsApp, protect, schedules:{notify:notifySchedule}, preloadModel:!startHidden });
    }
    throw error;
  }
}

function configureSession() {
  const allowedPermissions = new Set([
    'clipboard-sanitized-write',
    'clipboard-read',
    'fullscreen'
  ]);

  // The microphone is for the Jarvis page only, after a click on its button.
  // The camera and pages in the side browser never get access.
  const microphone = (webContents, types) => webContents === mainWindow?.webContents && isAppUrl(webContents.getURL()) && types?.length > 0 && types.every(type => type === 'audio');
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(allowedPermissions.has(permission) || (permission === 'media' && microphone(webContents, details?.mediaTypes)));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, origin, details) => {
    return allowedPermissions.has(permission) || (permission === 'media' && microphone(webContents, [details?.mediaType]));
  });

  const inFlight = new Set();
  session.defaultSession.on('will-download', (event, item) => {
    const filename = item.getFilename() || 'jarvis-download.json';
    const safeName = path.basename(filename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'jarvis-download.json';
    const downloadsDir = process.env.JARVIS_DOWNLOADS_DIR
      ? path.resolve(process.env.JARVIS_DOWNLOADS_DIR)
      : app.getPath('downloads');
    try {
      require('node:fs').mkdirSync(downloadsDir, { recursive: true });
    } catch {
      // Fall back to Electron's default save location resolution below.
    }
    const { name, ext } = path.parse(safeName);
    let destination = path.join(downloadsDir, safeName);
    for (let i = 1; inFlight.has(destination.toLowerCase()) || require('node:fs').existsSync(destination); i++) {
      destination = path.join(downloadsDir, name + ' (' + i + ')' + ext);
    }
    inFlight.add(destination.toLowerCase());
    item.setSavePath(destination);
    item.once('done', (doneEvent, state) => {
      inFlight.delete(destination.toLowerCase());
      if (state !== 'completed') return;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('jarvis:download', item.getSavePath());
    });
  });
}

function createWindow() {
  if (!serverHandle) return;

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 880,
    minHeight: 620,
    show: false,
    center: true,
    title: 'Jarvis',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true
    }
  });

  sidePanel=require('./side-browser.cjs')(mainWindow,serverHandle.url);
  mainWindow.webContents.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if(mainFrame && !inPlace){
      sidePanel?.close();
      serverHandle?.app.locals.projects.detach();
      void serverHandle?.app.locals.browsers.reset();
    }
  });
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  background.attach(mainWindow);
  // A hidden window keeps its work, but not a live web page.
  mainWindow.on('hide', () => sidePanel?.close());
  mainWindow.on('closed', () => {
    sidePanel?.close();
    sidePanel=null;
    serverHandle?.app.locals.projects.detach();
    void serverHandle?.app.locals.browsers.reset();
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openExternal(url);
  });

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  mainWindow.loadURL(serverHandle.url).catch((error) => {
    dialog.showErrorBox('Jarvis could not load', error.message);
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    if (details && details.reason !== 'clean-exit') {
      console.error('[jarvis] renderer stopped:', details.reason);
    }
  });
}

function trustedWindow(event) {
  return mainWindow && !mainWindow.isDestroyed() && event.sender===mainWindow.webContents &&
    event.senderFrame===event.sender.mainFrame && isAppUrl(event.senderFrame.url);
}

ipcMain.handle('jarvis:page',async(event,operation,arg)=>{
  if(!trustedWindow(event) || !sidePanel)throw Error('Open the browser from Jarvis.');
  return sidePanel.action(operation,arg);
});

ipcMain.handle('jarvis:folder', async (event,operation,id,editId)=>{
  if(!trustedWindow(event))throw Error('Choose a folder from the Jarvis window.');
  const projects=serverHandle.app.locals.projects;
  if(operation==='changes' && typeof id==='string'){
    return projects.review(id,editId);
  }
  if(operation==='export-patch' && typeof id==='string' && typeof editId==='string'){
    try {return await projects.exportPatch(id,editId)}
    catch(error){return {error:error.expose?error.message:'Could not prepare the patch.'}}
  }
  if(operation==='revoke' && typeof id==='string'){
    projects.revokeCommands(id);
    return null;
  }
  if(operation==='detach'){
    if(typeof id==='string'){projects.detach(id);await recent.closed()}
    return null;
  }
  if(operation==='recent')return recent.list();
  if(operation==='reopen' && typeof id==='string')return recent.open(id,()=>trustedWindow(event));
  if(operation==='forget' && typeof id==='string')return recent.remove(id);
  if(operation==='restore')return recent.restore(()=>!projects.active && trustedWindow(event));
  if(operation!=='choose')throw Error('Unknown folder action.');
  const picked=await dialog.showOpenDialog(mainWindow,{title:'Choose a trusted code folder',properties:['openDirectory']});
  if(picked.canceled || !picked.filePaths.length || !trustedWindow(event))return null;
  const folder=await attachFolder(picked.filePaths[0]);
  if(!folder.error)await recent.remember(folder);
  return folder;
});

async function attachFolder(dir) {
  try{return await serverHandle.app.locals.projects.attach(dir)}
  catch(error){return {error:error.expose?error.message:'Could not open this folder.'}}
}

ipcMain.handle('jarvis:copy', (event, text) => {
  const frameUrl = event.senderFrame ? event.senderFrame.url : '';
  if (!isAppUrl(frameUrl)) throw new Error('Clipboard request came from an untrusted page');
  clipboard.writeText(String(text ?? '').slice(0, 1000000));
  return true;
});

ipcMain.handle('jarvis:background', (event, operation, value) => {
  if (!trustedWindow(event)) throw Error('Change this in the Jarvis window.');
  if (operation === 'attention') {
    notices.approval(value);
    return null;
  }
  if (operation === 'finished') {
    notices.reply(value);
    return null;
  }
  if (operation === 'login' && canStartAtLogin) app.setLoginItemSettings({ ...loginItem, openAtLogin: value === true });
  return { canStartAtLogin, startAtLogin: canStartAtLogin && app.getLoginItemSettings(loginItem).openAtLogin };
});

app.setAppUserModelId('com.jarvis.desktop');

// With Jarvis in the tray, starting it again should open that copy.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => background?.show());

function setUpBackground() {
  const { store, localModels, schedules, agent } = serverHandle;
  background = createBackground({
    app, Tray, Menu, nativeImage, Notification, dialog, icon: path.join(__dirname, 'public', 'icons', 'icon-192.png'),
    silent: process.env.JARVIS_SILENT === '1',
    settings: () => savedSettings,
    saveSettings: patch => store.updateSettings(patch),
    openWindow: createWindow,
    summary() {
      const planned = schedules.list().filter(task => !task.paused && task.due).length;
      const chats = [...agent.gateways.adapters.values()].filter(adapter => adapter.connected !== false && !adapter.failed).length;
      return planned + (planned === 1 ? ' schedule' : ' schedules') + ' · ' + chats + (chats === 1 ? ' chat app' : ' chat apps') + ' connected';
    },
    stopWork() {
      serverHandle?.app.locals.stopStreams();
      agent.gateways.abortRuns();
      void serverHandle?.app.locals.projects.jobs.close();
      for (const entry of schedules.active.values()) entry.controller.abort();
    },
    models: {
      idle: ms => localModels.idle(ms),
      unload: () => localModels.unload(),
      reload() { if (savedSettings.activeModel?.type === 'gguf') void localModels.preload(savedSettings.activeModel.id).catch(() => {}); }
    }
  });
  localModels.onUse = () => background.modelUsed();
  notices = createFinishNotice({
    settings: () => savedSettings, away: background.away, notify: background.notify, open: openTarget, blocker: powerSaveBlocker,
    busy: () => serverHandle?.app.locals.isBusy()
  });
  recent = createRecentFolders({ file: path.join(store.dataDir, 'recent-folders.json'), attach: attachFolder, settings: () => savedSettings });
  agent.subagents.onEnd = task => notices.task(task);
  notices.start();
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  configureSession();
  try {
    serverHandle = await bootServer();
  } catch (error) {
    dialog.showErrorBox('Jarvis could not start', error.message || String(error));
    app.quit();
    return;
  }
  savedSettings = await serverHandle.store.getRawSettings();
  serverHandle.store.onSettings = next => { savedSettings = next; };
  setUpBackground();
  if (!startHidden || !background.startHidden()) createWindow();
  app.on('activate', () => background.show());
}).catch((error) => {
  dialog.showErrorBox('Jarvis could not start', error.message || String(error));
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', event => {
  notices?.stop();
  if (serverHandle) {
    const projects=serverHandle.app.locals.projects;
    void serverHandle.app.locals.closeSetup?.().catch(()=>{});
    try {
      serverHandle.server.close();
    } catch {
      // The process is exiting anyway.
    }
    serverHandle = null;
    if (projects.runningApps.size || projects.jobs.list().some(job => job.state === 'Running')) {
      // Give the command runner time to close its child process tree,
      // even if the renderer has already closed its stream.
      event.preventDefault();
      void projects.stopApps().finally(()=>app.quit());
    }
  }
});
