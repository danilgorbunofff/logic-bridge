import { Tray, Menu, nativeImage, app } from 'electron';
import type { BrowserWindow } from 'electron';
import { join } from 'node:path';

export class TrayManager {
  private tray: Tray | null = null;

  constructor(private readonly mainWindow: BrowserWindow) {}

  initialize(): void {
    const iconPath = join(__dirname, '../../resources/tray-icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    this.tray = new Tray(icon.resize({ width: 16, height: 16 }));
    this.tray.setToolTip('LogicBridge — Active');
    this.updateContextMenu('idle');
  }

  updateContextMenu(status: 'idle' | 'active' | 'blocked'): void {
    const statusLabel = {
      idle: '● Idle',
      active: '⚡ Agent Active',
      blocked: '⛔ Action Blocked',
    }[status];

    const menu = Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { type: 'separator' },
      {
        label: 'Open Dashboard',
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send('navigate', '/');
        },
      },
      {
        label: 'Audit Log',
        click: () => {
          this.mainWindow.show();
          this.mainWindow.webContents.send('navigate', '/logs');
        },
      },
      { type: 'separator' },
      {
        label: 'Quit LogicBridge',
        click: () => app.quit(),
      },
    ]);

    if (this.tray) {
      this.tray.setContextMenu(menu);
    }
  }
}
