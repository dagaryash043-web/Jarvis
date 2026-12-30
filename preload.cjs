'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisDesktop', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },
  chooseFolder: ()=>ipcRenderer.invoke('jarvis:folder','choose'),
  page:(operation,arg)=>ipcRenderer.invoke('jarvis:page',operation,arg),
  onPageState:callback=>{
    const listener=(_event,info)=>callback(info);
    ipcRenderer.on('jarvis:page-state',listener);
    return ()=>ipcRenderer.removeListener('jarvis:page-state',listener);
  },
  latestEdit: (id,editId)=>ipcRenderer.invoke('jarvis:folder','changes',id,editId),
  exportPatch: (id,editId)=>ipcRenderer.invoke('jarvis:folder','export-patch',id,editId),
  revokeCommands: id=>ipcRenderer.invoke('jarvis:folder','revoke',id),
  recentFolders: ()=>ipcRenderer.invoke('jarvis:folder','recent'),
  openRecentFolder: id=>ipcRenderer.invoke('jarvis:folder','reopen',id),
  forgetFolder: id=>ipcRenderer.invoke('jarvis:folder','forget',id),
  restoreFolder: ()=>ipcRenderer.invoke('jarvis:folder','restore'),
  detachFolder: id=>ipcRenderer.invoke('jarvis:folder','detach',id),
  background: (operation,value)=>ipcRenderer.invoke('jarvis:background',operation,value),
  onOpen: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, target) => callback(target);
    ipcRenderer.on('jarvis:open',listener);
    return () => ipcRenderer.removeListener('jarvis:open',listener);
  },
  copyText: (text) => ipcRenderer.invoke('jarvis:copy', String(text ?? '')),
  onSchedule: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, update) => callback(update);
    ipcRenderer.on('jarvis:schedule',listener);
    return () => ipcRenderer.removeListener('jarvis:schedule',listener);
  },
  onDownload: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, file) => callback(String(file || ''));
    ipcRenderer.on('jarvis:download', listener);
    return () => ipcRenderer.removeListener('jarvis:download', listener);
  }
});
