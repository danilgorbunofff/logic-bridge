export {};

declare global {
  interface Window {
    electron: {
      ipcRenderer: {
        send(channel: string, ...args: unknown[]): void;
        invoke(channel: string, ...args: unknown[]): Promise<unknown>;
        on(channel: string, listener: (...args: unknown[]) => void): void;
        removeListener(channel: string, listener: (...args: unknown[]) => void): void;
      };
    };
  }
}
