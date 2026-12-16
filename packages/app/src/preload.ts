import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('watcher', {
  onSnapshot: (cb: (sessions: unknown[]) => void) => { ipcRenderer.on('snapshot', (_e, s) => cb(s)); },
  onConfig: (cb: (cfg: unknown) => void) => { ipcRenderer.on('config', (_e, c) => cb(c)); },
  onSpeech: (cb: (msg: unknown) => void) => { ipcRenderer.on('speech', (_e, m) => cb(m)); },
  onUpdate: (cb: (state: unknown) => void) => { ipcRenderer.on('update', (_e, st) => cb(st)); },
  action: (name: string, payload?: unknown) => ipcRenderer.invoke('action', name, payload),
  ready: () => ipcRenderer.invoke('ready'),
});
