import {app, dialog, Menu, nativeImage, Tray} from 'electron';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

interface Registry {
  readonly httpBaseUrl: string;
  readonly pid: number;
  readonly serviceInstanceId: string;
}
interface Status {
  readonly state: string;
  readonly serviceInstanceId: string;
  readonly activeClientCount?: number | null;
  readonly activeRequestCount?: number | null;
}
interface Arguments {readonly registryPath: string; readonly tokenPath: string}

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (value === undefined || value.length === 0) throw new Error(`DOCLING_TRAY_ARGUMENT_MISSING: ${name}`);
  return value;
}
function parseArguments(): Arguments { return {registryPath: argument('--registry-path'), tokenPath: argument('--token-path')}; }
async function jsonFile<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, 'utf8')) as T; }
async function registry(path: string): Promise<Registry | null> {
  try { return await jsonFile<Registry>(path); }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return null;
    throw cause;
  }
}
async function processAlive(pid: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (cause) { return !!cause && typeof cause === 'object' && 'code' in cause && cause.code === 'EPERM'; }
}
async function request(reg: Registry, token: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${reg.httpBaseUrl}${path}`, { ...init, headers: {...init?.headers, 'X-Api-Key': token}, signal: AbortSignal.timeout(1500) });
}
async function readStatus(reg: Registry, token: string): Promise<Status> {
  const response = await request(reg, token, '/local-service/v1/status');
  if (!response.ok) throw new Error(`DOCLING_TRAY_STATUS_HTTP_${response.status}`);
  return await response.json() as Status;
}
function statusLabel(status: Status | undefined): string {
  if (!status) return '状态：正在连接服务';
  if (status.state === 'stopping') return '状态：正在退出';
  if (status.state !== 'ready') return `状态：${status.state}`;
  return '状态：运行中';
}
function menuTemplate(status: Status | undefined, onQuit: () => void): Electron.MenuItemConstructorOptions[] {
  const clients = status?.activeClientCount ?? 0;
  const requests = status?.activeRequestCount ?? 0;
  return [
    {label: 'Docling 服务', enabled: false},
    {label: statusLabel(status), enabled: false},
    {label: `客户端：${clients} · 解析任务：${requests}`, enabled: false},
    {type: 'separator'},
    {label: status?.state === 'stopping' ? '正在退出 Docling…' : '退出 Docling', enabled: status?.state !== 'stopping', click: onQuit},
  ];
}

async function run(): Promise<void> {
  const {registryPath, tokenPath} = parseArguments();
  if (process.platform === 'darwin') app.dock?.hide();
  let service: Registry | null = null;
  const deadline = Date.now() + 90_000;
  while (service === null && Date.now() < deadline) {
    service = await registry(registryPath);
    if (service === null) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (service === null) throw new Error('DOCLING_TRAY_REGISTRY_TIMEOUT');
  const token = (await readFile(tokenPath, 'utf8')).trim();
  if (!token) throw new Error('DOCLING_TRAY_TOKEN_EMPTY');
  const iconPath = join(app.getAppPath(), 'docling', 'assets', 'menu-bar-logo.png');
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) throw new Error(`DOCLING_TRAY_ICON_MISSING: ${iconPath}`);
  const tray = new Tray(icon);
  let status: Status | undefined;
  let quitting = false;
  const refresh = async () => {
    try {
      const current = await registry(registryPath);
      if (current === null || !(await processAlive(service?.pid ?? 0))) { app.quit(); return; }
      if (current.serviceInstanceId !== service?.serviceInstanceId) { app.quit(); return; }
      service = current; status = await readStatus(current, token);
      tray.setToolTip(`Docling 服务 · ${statusLabel(status).replace(/^状态：/u, '')}`);
      tray.setContextMenu(Menu.buildFromTemplate(menuTemplate(status, () => { void quitService(); })));
    } catch {
      tray.setToolTip('Docling 服务 · 连接中');
      tray.setContextMenu(Menu.buildFromTemplate(menuTemplate(undefined, () => { void quitService(); })));
    }
  };
  const quitService = async () => {
    if (quitting || service === null) return;
    if ((status?.activeRequestCount ?? 0) > 0) {
      const result = await dialog.showMessageBox({type: 'warning', buttons: ['退出 Docling', '继续运行'], defaultId: 1,
        title: '退出 Docling？', message: `当前有 ${status?.activeRequestCount ?? 0} 个解析任务。退出会中断所有客户端的解析；历史解析结果保留。`});
      if (result.response !== 0) return;
    }
    quitting = true;
    try { await request(service, token, '/local-service/v1/shutdown', {method: 'POST'}); } catch { /* poll observes daemon exit */ }
    const stopDeadline = Date.now() + 30_000;
    while (Date.now() < stopDeadline) {
      if (!(await processAlive(service.pid))) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    app.quit();
  };
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate(undefined, () => { void quitService(); })));
  await refresh();
  const timer = setInterval(() => { void refresh(); }, 250);
  app.on('before-quit', () => { clearInterval(timer); tray.destroy(); });
}

app.setName('Docling 服务');
void app.whenReady().then(run).catch(cause => {
  console.error(cause instanceof Error ? cause.stack ?? cause.message : cause);
  app.exit(1);
});
