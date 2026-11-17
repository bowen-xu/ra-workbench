/** macOS menu bar belongs to the same daemon process that owns inference. */
import { fileURLToPath } from 'node:url';
import { app, dialog, Menu, nativeImage, Tray } from 'electron';
import { ServiceControl, statusLabel } from './control.mts';
import type { ServiceControlStatus } from './control.mts';

export class MenuBar {
  private readonly icon: Tray; private previous: string | null = null;
  constructor(private readonly control: ServiceControl) {
    const image = nativeImage.createFromPath(fileURLToPath(new URL('../assets/menu-bar-logo.png', import.meta.url)));
    image.setTemplateImage(true); this.icon = new Tray(image); this.icon.setToolTip('Docling 服务 · 正在启动');
    this.update(control.status());
  }
  update(status: ServiceControlStatus): void {
    const identity = JSON.stringify(status); if (this.previous === identity) return;
    this.icon.setContextMenu(Menu.buildFromTemplate([
      { label: 'Docling 服务', enabled: false }, { label: statusLabel(status), enabled: false },
      { label: `客户端：${status.clients} · 解析任务：${status.requests}`, enabled: false },
      { label: status.port === undefined ? '地址：正在准备' : `地址：127.0.0.1:${status.port}`, enabled: false }, { type: 'separator' },
      { label: status.stopping ? '正在退出 Docling…' : '退出 Docling', enabled: !status.stopping, click: () => this.quit() },
    ]));
    this.icon.setToolTip(`Docling 服务 · ${statusLabel(status)}`); this.previous = identity;
  }
  quit(): void {
    const status = this.control.status(); if (status.stopping) return;
    if (status.requests > 0) {
      const answer = dialog.showMessageBoxSync({ title: '退出 Docling？', type: 'warning', buttons: ['退出 Docling', '继续运行'],
        defaultId: 1, cancelId: 1,
        message: `当前有 ${status.requests} 个解析任务。退出会中断所有客户端的解析；当前页面处理结束后退出，历史解析结果保留。` });
      if (answer !== 0) return;
    }
    this.control.requestStop();
  }
  close(): void { this.icon.destroy(); }
}
export async function run(control: ServiceControl, server: () => Promise<void>): Promise<void> {
  app.setActivationPolicy('accessory'); app.dock?.hide(); await app.whenReady();
  const menu = new MenuBar(control), unsubscribe = control.subscribe(status => menu.update(status));
  try { await server(); }
  catch (cause) { throw new Error(`[server_failed] ${String(cause)}`, { cause }); }
  finally { unsubscribe(); menu.close(); }
}
