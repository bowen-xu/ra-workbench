import { app, dialog, Menu, nativeImage, Tray } from 'electron';
import { readFile } from 'node:fs/promises';
import { trayStatusLabel } from './tray-helper-protocol.mts';
import type { TrayRemoteStatus as RemoteStatus } from './tray-helper-protocol.mts';

interface Registry {
  serviceInstanceId: string;
  httpBaseUrl: string;
  pid: number;
}

function argumentsMap(arguments_: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (let index = 0; index + 1 < arguments_.length; index += 2) {
    const key = arguments_[index], value = arguments_[index + 1];
    if (key?.startsWith('--') && value !== undefined) result.set(key, value);
  }
  return result;
}

function required(arguments_: Map<string, string>, key: string): string {
  const value = arguments_.get(key);
  if (!value) throw new Error(`missing tray argument ${key}`);
  return value;
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function decodeRegistry(value: unknown): Registry | null {
  const row = record(value);
  if (row === null || typeof row.serviceInstanceId !== 'string' || typeof row.httpBaseUrl !== 'string') return null;
  const pid = integer(row.pid);
  if (pid === null) return null;
  let url: URL;
  try { url = new URL(row.httpBaseUrl); }
  catch { return null; }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port === '') return null;
  return {serviceInstanceId: row.serviceInstanceId, httpBaseUrl: row.httpBaseUrl.replace(/\/$/u, ''), pid};
}

function decodeStatus(value: unknown): RemoteStatus | null {
  const row = record(value);
  if (row === null || typeof row.serviceInstanceId !== 'string' || typeof row.state !== 'string') return null;
  if (row.state !== 'ready' && row.state !== 'draining') return null;
  return {
    serviceInstanceId: row.serviceInstanceId,
    state: row.state,
    port: 0,
    activeClientCount: integer(row.activeClientCount),
    activeRequestCount: integer(row.activeRequestCount),
  };
}

async function readRegistry(path: string): Promise<Registry | null> {
  try { return decodeRegistry(JSON.parse(await readFile(path, 'utf8'))); }
  catch { return null; }
}

async function readToken(path: string): Promise<string | null> {
  try { return (await readFile(path, 'utf8')).trim() || null; }
  catch { return null; }
}

class RemoteMenuBar {
  readonly icon: Tray;
  readonly #shutdown: () => Promise<void>;
  #previous: string | null = null;
  #status: RemoteStatus = {serviceInstanceId: '', state: 'starting', port: 0, activeClientCount: 0, activeRequestCount: 0};
  #stopping = false;

  constructor(iconPath: string | undefined, shutdown: () => Promise<void>) {
    this.#shutdown = shutdown;
    const image = iconPath === undefined ? nativeImage.createEmpty() : nativeImage.createFromPath(iconPath);
    image.setTemplateImage(true);
    this.icon = new Tray(image);
    this.icon.setToolTip('Docling 服务 · 正在启动');
    this.update(this.#status);
  }

  update(status: RemoteStatus): void {
    this.#status = status;
    const identity = JSON.stringify(status);
    if (identity === this.#previous) return;
    const requests = status.activeRequestCount ?? 0;
    const clients = status.activeClientCount ?? 0;
    this.icon.setContextMenu(Menu.buildFromTemplate([
      {label: 'Docling 服务', enabled: false},
      {label: trayStatusLabel(status), enabled: false},
      {label: `客户端：${clients} · 解析任务：${requests}`, enabled: false},
      {label: status.port === 0 ? '地址：正在准备' : `地址：127.0.0.1:${status.port}`, enabled: false},
      {type: 'separator'},
      {label: this.#stopping || status.state === 'draining' ? '正在退出 Docling…' : '退出 Docling',
        enabled: !this.#stopping && status.state !== 'draining', click: () => { void this.quit(); }},
    ]));
    this.icon.setToolTip(`Docling 服务 · ${trayStatusLabel(status)}`);
    this.#previous = identity;
  }

  async quit(): Promise<void> {
    if (this.#stopping) return;
    const requests = this.#status.activeRequestCount ?? 0;
    if (requests > 0) {
      const answer = dialog.showMessageBoxSync({
        title: '退出 Docling？', type: 'warning', buttons: ['退出 Docling', '继续运行'], defaultId: 1, cancelId: 1,
        message: `当前有 ${requests} 个解析任务。退出会中断所有客户端的解析；当前页面处理结束后退出，历史解析结果保留。`,
      });
      if (answer !== 0) return;
    }
    this.#stopping = true;
    this.update({...this.#status, state: 'draining'});
    try { await this.#shutdown(); }
    catch (cause) {
      this.#stopping = false;
      console.error(cause instanceof Error ? cause.message : String(cause));
      this.update(this.#status);
    }
  }

  close(): void { this.icon.destroy(); }
}

async function requestStatus(registry: Registry, token: string): Promise<RemoteStatus | null> {
  try {
    const response = await fetch(`${registry.httpBaseUrl}/local-service/v1/status`, {
      headers: {'X-Api-Key': token}, signal: AbortSignal.timeout(1_000),
    });
    if (!response.ok) return null;
    const status = decodeStatus(await response.json());
    return status?.serviceInstanceId === registry.serviceInstanceId ? {...status, port: Number(new URL(registry.httpBaseUrl).port)} : null;
  } catch { return null; }
}

async function requestShutdown(registry: Registry, token: string): Promise<void> {
  const response = await fetch(`${registry.httpBaseUrl}/local-service/v1/shutdown`, {
    method: 'POST', headers: {'X-Api-Key': token}, signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok && response.status !== 409) throw new Error(`Docling shutdown failed: HTTP ${response.status}`);
}

function schedule(callback: () => void): ReturnType<typeof setTimeout> { return setTimeout(callback, 250); }

/** Runs in a separate Electron process. It never owns inference or a client lease. */
export async function runTrayHelper(arguments_: readonly string[]): Promise<void> {
  const map = argumentsMap(arguments_);
  const registryPath = required(map, '--registry-path');
  const tokenPath = required(map, '--token-path');
  const iconPath = map.get('--icon-path');
  app.setActivationPolicy('accessory');
  app.dock?.hide();
  await app.whenReady();
  let current: Registry | null = null;
  const menu = new RemoteMenuBar(iconPath, async () => {
    if (current === null) return;
    const token = await readToken(tokenPath);
    if (token !== null) await requestShutdown(current, token);
  });
  let expectedInstance: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    menu.close();
    app.quit();
  };
  const tick = async (): Promise<void> => {
    if (closed) return;
    const registry = await readRegistry(registryPath);
    if (registry === null) {
      if (expectedInstance !== undefined) close();
      else timer = schedule(() => { void tick(); });
      return;
    }
    if (expectedInstance !== undefined && expectedInstance !== registry.serviceInstanceId) { close(); return; }
    expectedInstance ??= registry.serviceInstanceId;
    current = registry;
    const token = await readToken(tokenPath);
    const status = token === null ? null : await requestStatus(registry, token);
    if (status !== null) menu.update(status);
    timer = schedule(() => { void tick(); });
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  timer = schedule(() => { void tick(); });
}

if (import.meta.main) {
  void runTrayHelper(process.argv.slice(2)).catch(cause => {
    console.error(cause instanceof Error ? cause.message : String(cause));
    app.exit(1);
  });
}
