const { contextBridge, ipcRenderer } = require('electron');

// ช่องพิมพ์เบอร์สมาชิกที่เคาน์เตอร์ — ส่งเบอร์ไปให้โมดูลสมาชิก (ผลคืนมาเป็นข้อความไทย)
contextBridge.exposeInMainWorld('phoneApi', {
  submit: (phone, opts) => ipcRenderer.invoke('member:phone-submit', phone, opts),
  close: () => ipcRenderer.invoke('member:phone-close')
});
