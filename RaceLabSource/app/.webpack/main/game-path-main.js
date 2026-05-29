'use strict';
const fs = require('node:fs');
const path = require('node:path');

try {
  const electron = require('electron');
  const { app, dialog, ipcMain, Menu, MenuItem, BrowserWindow: OriginalBrowserWindow, webContents } = electron;
  const preloadFile = path.join(__dirname, 'game-path-preload.js');

  function patchBrowserWindowOptions(options) {
    if (!options || typeof options !== 'object') return options;
    const patched = { ...options };
    patched.webPreferences = { ...options.webPreferences };
    const args = Array.isArray(patched.webPreferences.additionalArguments)
      ? patched.webPreferences.additionalArguments.slice()
      : [];
    if (patched.webPreferences.preload) {
      try {
        args.push(`--racelab-preload=${JSON.stringify(patched.webPreferences.preload)}`);
      } catch (e) {
        console.error('Failed to serialize existing preload path', e);
      }
    }
    patched.webPreferences.preload = preloadFile;
    patched.webPreferences.additionalArguments = args;
    return patched;
  }

  function BrowserWindow(options = {}, ...rest) {
    return new OriginalBrowserWindow(patchBrowserWindowOptions(options), ...rest);
  }
  Object.setPrototypeOf(BrowserWindow, OriginalBrowserWindow);
  BrowserWindow.prototype = OriginalBrowserWindow.prototype;
  electron.BrowserWindow = BrowserWindow;

  const cfgFile = () => path.join(app.getPath('userData'), 'racelab-gamepath.json');

  function readConfig() {
    try {
      const raw = fs.readFileSync(cfgFile(), 'utf8');
      return JSON.parse(raw || '{}');
    } catch (e) {
      return {};
    }
  }

  function saveGamePath(p, key) {
    try {
      const cfg = readConfig();
      cfg.paths = cfg.paths || {};
      const k = key || '__global__';
      cfg.paths[k] = p;
      fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
      fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2), 'utf8');
    } catch (e) {
      console.error('Failed to save game path', e);
    }
  }

  ipcMain.handle('racelab-getGamePath', async (event, key) => {
    const cfg = readConfig();
    const k = key || '__global__';
    return (cfg.paths && cfg.paths[k]) || null;
  });

  ipcMain.handle('racelab-selectGamePath', async (event, key) => {
    const win = BrowserWindow.getFocusedWindow();
    try {
      const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
      saveGamePath(res.filePaths[0], key);
      try {
        webContents.getAllWebContents().forEach(wc => {
          try { wc.send('racelab-gamepath-changed', { key: key || '__global__', path: res.filePaths[0] }); } catch (e) {}
        });
      } catch (e) {}
      return res.filePaths[0];
    } catch (e) {
      console.error('dialog error', e);
      return null;
    }
  });

  function addMenuItem() {
    try {
      const existingMenu = Menu.getApplicationMenu();
      if (existingMenu && existingMenu.items.some(item => item.label === 'Game Path')) {
        return;
      }

      const setPathItem = new MenuItem({
        label: 'Set Game Path',
        click: async () => {
          const win = BrowserWindow.getFocusedWindow();
          const res = await dialog.showOpenDialog(win, {
            title: 'Select game install folder',
            properties: ['openDirectory']
          });
          if (!res.canceled && res.filePaths && res.filePaths[0]) {
            saveGamePath(res.filePaths[0], null);
            try {
              webContents.getAllWebContents().forEach(wc => {
                try { wc.send('racelab-gamepath-changed', { key: '__global__', path: res.filePaths[0] }); } catch (e) {}
              });
            } catch (e) {}
          }
        }
      });

      let appMenu = Menu.getApplicationMenu();
      if (!appMenu) {
        Menu.setApplicationMenu(Menu.buildFromTemplate([
          { label: 'Game Path', submenu: [ setPathItem ] }
        ]));
        return;
      }

      try {
        appMenu.append(setPathItem);
        Menu.setApplicationMenu(appMenu);
        return;
      } catch (e) {
        // If top-level append fails, add a dedicated Game Path menu instead
      }

      try {
        const newMenu = new Menu();
        newMenu.append(setPathItem);
        appMenu.append(new MenuItem({ label: 'Game Path', submenu: newMenu }));
        Menu.setApplicationMenu(appMenu);
      } catch (e) {
        // fallback: replace menu preserving labels, plus a Game Path entry
        try {
          const existingTemplate = [];
          const items = Menu.getApplicationMenu().items || [];
          for (const it of items) existingTemplate.push({ label: it.label || '', submenu: [] });
          existingTemplate.push({ label: 'Game Path', submenu: [ { label: 'Set Game Path', click: setPathItem.click } ] });
          Menu.setApplicationMenu(Menu.buildFromTemplate(existingTemplate));
        } catch (err) {
          Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Game Path', submenu: [ setPathItem ] }]));
        }
      }
    } catch (e) {
      console.error('addMenuItem failed', e);
    }
  }

  if (app.isReady()) {
    addMenuItem();
    setTimeout(addMenuItem, 1000);
    setTimeout(addMenuItem, 3000);
  } else {
    app.whenReady().then(() => {
      addMenuItem();
      setTimeout(addMenuItem, 1000);
      setTimeout(addMenuItem, 3000);
      app.on('browser-window-created', () => { addMenuItem(); });
    }).catch(() => {});
  }

  // Inject renderer script into existing and new windows to add UI control
  function injectIntoWebContents(wc) {
    if (!wc || wc.isDestroyed && wc.isDestroyed()) return;
    const script = `(() => {
      try {
        const ipcBridge = window.racelabGamePath || window.electronGamePath || (typeof window.require === 'function' ? (() => {
          try {
            const { ipcRenderer } = window.require('electron');
            return { invoke: ipcRenderer.invoke.bind(ipcRenderer), on: ipcRenderer.on.bind(ipcRenderer) };
          } catch (e) { return null; }
        })() : null);
        if (!ipcBridge || typeof ipcBridge.invoke !== 'function') {
          console.warn('racelab-gamepath: ipc bridge not available');
          return;
        }

        function sanitizeKey(s){ return String(s||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'') || '__unknown__'; }

        function getPageKey() {
          const titleKey = sanitizeKey(document.title || '');
          if (titleKey !== '__unknown__') return titleKey;
          const heading = document.querySelector('h1,h2,h3');
          if (heading && heading.textContent) return sanitizeKey(heading.textContent);
          return sanitizeKey(window.location.pathname || '__global__');
        }

        function findGameKeyForNode(node){
          try {
            let el = node;
            for (let depth=0; depth<4 && el; depth++, el = el.parentElement){
              const textCandidates = Array.from(el.querySelectorAll('h1,h2,h3,h4,span,p,label,div'));
              for (const c of textCandidates){
                const t = (c.textContent||'').trim();
                if (!t) continue;
                if (/\bconfigure\b/i.test(t)) continue;
                if (t.length > 1 && t.length < 60) return sanitizeKey(t);
              }
            }
            const prev = node.previousElementSibling || node.parentElement && node.parentElement.previousElementSibling;
            const txt = prev && (prev.textContent||'').trim();
            if (txt) return sanitizeKey(txt);
            return getPageKey();
          } catch(e){ return getPageKey(); }
        }

        function isGameSetupPage() {
          try {
            const titleTexts = Array.from(document.querySelectorAll('h1,h2,h3,h4,span,div')).map(el => (el.textContent || '').trim()).filter(Boolean);
            return titleTexts.some(t => /\bgame\s*setup\b/i.test(t));
          } catch (e) {
            return false;
          }
        }

        function addGameSetupHeaderButton() {
          try {
            if (!isGameSetupPage()) return false;
            if (document.querySelector('[data-racelab-gamepath-setup]')) return true;
            const heading = Array.from(document.querySelectorAll('h1,h2,h3')).find(el => /\bgame\s*setup\b/i.test((el.textContent||'').trim()));
            const target = heading || document.querySelector('div,span');
            if (!target) return false;

            const btn = document.createElement('button');
            btn.textContent = 'Set Game Path';
            btn.className = 'racelab-gamepath-btn';
            btn.setAttribute('data-racelab-gamepath-setup','1');
            btn.style.marginLeft = '12px';
            btn.onclick = async function() {
              try {
                const pageKey = getPageKey();
                const p = await ipcBridge.invoke('racelab-selectGamePath', pageKey);
                if (p) updateDisplayForKey(pageKey, p);
              } catch (e) { console.error(e); }
            };

            const wrapper = document.createElement('span');
            wrapper.style.display = 'inline-flex';
            wrapper.style.alignItems = 'center';
            wrapper.appendChild(btn);
            if (heading && heading.parentElement) {
              heading.parentElement.insertBefore(wrapper, heading.nextSibling);
            } else if (target.parentElement) {
              target.parentElement.insertBefore(wrapper, target.nextSibling);
            } else {
              document.body.insertBefore(wrapper, document.body.firstChild);
            }
            return true;
          } catch (e) {
            return false;
          }
        }

        function makeStyle() {
          if (document.getElementById('racelab-gamepath-style')) return;
          const style = document.createElement('style');
          style.id = 'racelab-gamepath-style';
          style.textContent = '\n.racelab-gamepath-btn{margin-left:8px;padding:4px 8px;border-radius:4px;border:1px solid #888;background:#f3f3f3;color:#111;font-size:12px;cursor:pointer}\n.racelab-gamepath-display{margin-left:8px;color:#666;font-size:12px}\n';
          document.head && document.head.appendChild(style);
        }

        function createFloatingButton(key) {
          try {
            const pageKey = key || getPageKey();
            if (document.querySelector('[data-racelab-gamepath-floating]')) return;
            const container = document.createElement('div');
            container.style.position = 'fixed';
            container.style.bottom = '16px';
            container.style.right = '16px';
            container.style.zIndex = '999999';
            container.style.display = 'flex';
            container.style.alignItems = 'center';
            container.style.background = 'rgba(255,255,255,0.95)';
            container.style.border = '1px solid rgba(0,0,0,0.2)';
            container.style.borderRadius = '8px';
            container.style.padding = '6px';
            container.style.boxShadow = '0 2px 12px rgba(0,0,0,0.2)';
            container.setAttribute('data-racelab-gamepath-floating','1');
            container.setAttribute('data-racelab-gamepath-key', pageKey);

            const btn = document.createElement('button');
            btn.textContent = 'Set Game Path';
            btn.className = 'racelab-gamepath-btn';
            btn.onclick = async function() {
              try {
                const p = await ipcBridge.invoke('racelab-selectGamePath', pageKey);
                if (p) updateDisplayForKey(pageKey, p);
              } catch (e) { console.error(e); }
            };

            const disp = document.createElement('span');
            disp.className = 'racelab-gamepath-display';
            disp.style.background = '#fff';
            disp.style.padding = '4px 8px';
            disp.style.border = '1px solid #888';
            disp.style.borderRadius = '4px';
            disp.style.marginLeft = '8px';
            disp.textContent = 'Path: ...';
            disp.setAttribute('data-racelab-gamepath-display','1');
            disp.setAttribute('data-racelab-gamepath-key', pageKey);

            container.appendChild(btn);
            container.appendChild(disp);
            (document.body || document.documentElement).appendChild(container);
            ipcBridge.invoke('racelab-getGamePath', pageKey).then(p=>{ if (p) updateDisplayForKey(pageKey,p); else updateNotFound(pageKey); }).catch(()=>{});
          } catch (e) { console.error('createFloatingButton error', e); }
        }

        function addButtons() {
          try {
            const isSetup = addGameSetupHeaderButton();
            const candidates = Array.from(document.querySelectorAll('button, a, span, div'));
            let added = 0;
            for (const node of candidates){
              try {
                if (!node) continue;
                const text = (node.textContent || node.innerText || '').trim();
                if (!text) continue;
                if (/\bconfigure\b/i.test(text)){
                  const parent = node.parentElement || node;
                  if (!parent) continue;
                  const gameKey = findGameKeyForNode(node);
                  if (!gameKey) continue;
                  if (parent.querySelector('[data-racelab-gamepath-key="'+gameKey+'"]')) continue;
                  const btn = document.createElement('button');
                  btn.textContent = 'Set Game Path';
                  btn.className = 'racelab-gamepath-btn';
                  btn.setAttribute('data-racelab-gamepath','1');
                  btn.setAttribute('data-racelab-gamepath-key', gameKey);
                  btn.onclick = async function(){
                    try {
                      const p = await ipcBridge.invoke('racelab-selectGamePath', gameKey);
                      if (p) updateDisplayForKey(gameKey, p);
                    } catch(e){ console.error(e); }
                  };
                  const disp = document.createElement('span');
                  disp.className = 'racelab-gamepath-display';
                  disp.setAttribute('data-racelab-gamepath-display','1');
                  disp.setAttribute('data-racelab-gamepath-key', gameKey);
                  disp.textContent = 'Path: ...';
                  if (node.nextSibling) parent.insertBefore(btn, node.nextSibling); else parent.appendChild(btn);
                  if (btn.nextSibling) parent.insertBefore(disp, btn.nextSibling); else parent.appendChild(disp);
                  ipcBridge.invoke('racelab-getGamePath', gameKey).then(p=>{ if (p) updateDisplayForKey(gameKey,p); else updateNotFound(gameKey); }).catch(()=>{});
                  added++;
                }
              } catch(inner){ }
            }
            if (added === 0) createFloatingButton(getPageKey());
            return added > 0;
          } catch(e){ console.error('addButtons error', e); }
          return false;
        }

        function updateDisplayForKey(key, p){
          try{
            const el = document.querySelector('[data-racelab-gamepath-display][data-racelab-gamepath-key="'+key+'"]');
            if (el) el.textContent = 'Path: ' + p;
          }catch(e){}
        }

        function updateNotFound(key){
          try{
            const el = document.querySelector('[data-racelab-gamepath-display][data-racelab-gamepath-key="'+key+'"]');
            if (el) el.textContent = 'Path: not set';
          }catch(e){}
        }

        function ensureObserver(){
          try{
            makeStyle();
            const root = document.body || document.documentElement;
            if (!root) return;
            const mo = new MutationObserver(()=>{ addButtons(); });
            mo.observe(root, { childList: true, subtree: true });
            addButtons();
            ipcBridge.on && ipcBridge.on('racelab-gamepath-changed', (msg)=>{
              try{ if (msg && msg.key) updateDisplayForKey(msg.key, msg.path); }catch(e){}
            });
          }catch(e){ console.error('ensureObserver error', e); }
        }

        if (document.readyState === 'complete' || document.readyState === 'interactive') ensureObserver(); else window.addEventListener('DOMContentLoaded', ensureObserver);
      } catch (ex) { console.error('injected script error', ex); }
    })();`;
    try { wc.executeJavaScript(script).catch(()=>{}); } catch (e) { /* ignore */ }
  }
  app.on('browser-window-created', (ev, win) => { try { injectIntoWebContents(win.webContents); } catch (_) {} });
  try { BrowserWindow.getAllWindows().forEach(w => injectIntoWebContents(w.webContents)); } catch(e){}

} catch (e) {
  console.error('game-path-main initialization failed', e);
}
