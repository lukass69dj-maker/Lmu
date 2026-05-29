'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function parseExistingPreload() {
  if (!Array.isArray(process.argv)) return null;
  const arg = process.argv.find(a => typeof a === 'string' && a.startsWith('--racelab-preload='));
  if (!arg) return null;
  try {
    return JSON.parse(arg.slice('--racelab-preload='.length));
  } catch (e) {
    console.error('racelab-gamepath preload parse failed', e);
    return null;
  }
}

const existingPreload = parseExistingPreload();
if (existingPreload) {
  try {
    require(existingPreload);
  } catch (e) {
    console.error('racelab-gamepath existing preload failed', e);
  }
}

const bridge = {
  invoke(channel, ...args) {
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, listener) {
    const wrapped = (event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  }
};

try {
  if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
    contextBridge.exposeInMainWorld('racelabGamePath', bridge);
  } else {
    window.racelabGamePath = bridge;
  }
} catch (e) {
  window.racelabGamePath = bridge;
}
