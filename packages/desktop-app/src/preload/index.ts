import { contextBridge, ipcRenderer } from 'electron';

// Expose a safe subset of ipcRenderer to the renderer process via contextBridge.
// This ensures contextIsolation: true while still allowing IPC communication.
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send(channel: string, ...args: unknown[]): void {
      ipcRenderer.send(channel, ...args);
    },
    invoke(channel: string, ...args: unknown[]): Promise<unknown> {
      return ipcRenderer.invoke(channel, ...args);
    },
    on(channel: string, listener: (...args: unknown[]) => void): void {
      // Strip the internal Electron `event` arg so renderer callbacks get clean data
      ipcRenderer.on(channel, (_event, ...args) => listener(...args));
    },
    removeListener(channel: string, listener: (...args: unknown[]) => void): void {
      ipcRenderer.removeListener(channel, listener);
    },
  },
});
