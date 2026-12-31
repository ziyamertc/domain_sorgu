const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  notify: (payload) => ipcRenderer.invoke('ds:notify', payload),
  savePdf: (options) => ipcRenderer.invoke('ds:save-pdf', options || {}),
});
