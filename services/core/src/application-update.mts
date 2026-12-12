// Original core/application_update.rs, c54f796: application-owned state around one retained official signed-update operation.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {WatchValue} from './runtime/watch-value.mts';
import type {ApplicationUpdatePlatform, OfficialUpdate, OfficialUpdateError, OfficialUpdateFuture} from './application-update/platform.mts';
export interface UpdateStatus {revision: bigint; phase: string; version: string | null; downloaded: bigint; total: bigint | null; readyToInstall: boolean; message: string}
export const UpdateStatusSerde = defineSerde<UpdateStatus>({kind: 'struct', denyUnknown: false, fields: {revision: {shape: {kind: 'u64'}}, phase: {shape: {kind: 'string'}}, version: {shape: {kind: 'option', item: {kind: 'string'}}}, downloaded: {shape: {kind: 'u64'}}, total: {shape: {kind: 'option', item: {kind: 'u64'}}}, readyToInstall: {shape: {kind: 'bool'}}, message: {shape: {kind: 'string'}}}});
export const defaultStatus = (): UpdateStatus => ({revision: 0n, phase: 'idle', version: null, downloaded: 0n, total: null, readyToInstall: false, message: '检查更新'});
interface Inner {status: UpdateStatus; update: OfficialUpdate | null; verified: Uint8Array | null; control: WatchValue<boolean> | null; lastProgress: number | null}
export class ApplicationUpdate {
  private readonly inner: Inner = {status: defaultStatus(), update: null, verified: null, control: null, lastProgress: null};
  status(): UpdateStatus {return structuredClone(this.inner.status);}
  progress(app: ApplicationUpdatePlatform, length: number, total: bigint | null): void {
    const inner = this.inner; inner.status.downloaded += BigInt(length); inner.status.total = total;
    const now = performance.now(); if (inner.lastProgress !== null && now - inner.lastProgress < 80) return;
    inner.lastProgress = now; inner.status.revision += 1n;
    try {app.emit('application-update-status', structuredClone(inner.status));} catch {/* Original ignored emitter result. */}
  }
  change(app: ApplicationUpdatePlatform, edit: (inner: Inner) => void): UpdateStatus {
    edit(this.inner); this.inner.status.revision += 1n; const status = this.status();
    try {app.emit('application-update-status', status);} catch {/* Original ignored emitter result. */}
    return status;
  }
  fail(app: ApplicationUpdatePlatform, code: string, reason: string): UpdateStatus {return this.change(app, inner => {inner.control?.close(); inner.control = null; inner.status.phase = 'failed'; inner.status.message = `更新失败：${reason}（错误码：${code}）`;});}
  async check(app: ApplicationUpdatePlatform): Promise<UpdateStatus> {
    const inner = this.inner;
    if (['checking', 'downloading', 'paused', 'downloaded', 'installing'].includes(inner.status.phase)) return this.status();
    inner.status.phase = 'checking';
    this.change(app, inner => {inner.update = null; inner.verified = null; inner.status = {...defaultStatus(), revision: inner.status.revision, phase: 'checking', message: '正在检查更新…'};});
    const result = await app.check(30_000);
    if (!result.ok) return this.fail(app, 'update_check_failed', safeReason(result.error));
    const update = result.value;
    return this.change(app, inner => {inner.status.version = update?.version ?? null; inner.status.phase = update === null ? 'upToDate' : 'available'; inner.status.message = update === null ? '当前已是最新版本。' : `下载更新 ${update.version}`; inner.update = update;});
  }
  async download(app: ApplicationUpdatePlatform): Promise<UpdateStatus> {
    const inner = this.inner;
    if (!['available', 'failed'].includes(inner.status.phase) || inner.verified !== null || inner.update === null) return this.status();
    const update = inner.update, control = new WatchValue(false); inner.control = control; inner.status.phase = 'downloading';
    this.change(app, inner => {inner.status.downloaded = 0n; inner.status.total = null; inner.lastProgress = null; inner.status.message = `正在下载 ${update.version}，点击暂停`;});
    const download = update.download((length, total) => this.progress(app, length, total), () => {});
    const result = await pausable(download, control);
    if (!result.ok) return this.fail(app, 'update_download_failed', safeReason(result.error));
    return this.change(app, inner => {inner.verified = result.value; inner.control?.close(); inner.control = null; inner.status.readyToInstall = true; inner.status.phase = 'downloaded'; inner.status.message = `${update.version} 已通过验签，正在准备安装…`;});
  }
  pause(app: ApplicationUpdatePlatform, paused: boolean): UpdateStatus {
    return this.change(app, inner => {if (['downloading', 'paused'].includes(inner.status.phase)) {inner.control?.sendReplace(paused); inner.status.phase = paused ? 'paused' : 'downloading'; inner.status.message = paused ? '下载已暂停，点击继续' : '正在下载，点击暂停';}});
  }
  async install(app: ApplicationUpdatePlatform): Promise<UpdateStatus> {
    const inner = this.inner;
    if (!['downloaded', 'failed'].includes(inner.status.phase) || inner.update === null || inner.verified === null) return this.status();
    const update = inner.update, bytes = inner.verified; inner.status.phase = 'installing';
    this.change(app, inner => {inner.status.phase = 'installing'; inner.status.message = '正在安装更新…';});
    let outcome: Awaited<ReturnType<OfficialUpdate['install']>>;
    try { outcome = await update.install(bytes); }
    catch { return this.fail(app, 'update_install_failed', '安装工作线程未能返回结果'); }
    if (!outcome.joined) return this.fail(app, 'update_worker_failed', '安装工作线程未完成');
    if (!outcome.result.ok) return this.fail(app, 'update_install_failed', safeReason(outcome.result.error));
    return app.restart();
  }
}
/** Same official future survives every pause/resume. Do not replace this with a newly started download or an eager Promise. */
export async function pausable<T>(future: OfficialUpdateFuture<T>, paused: WatchValue<boolean>): Promise<T> {
  for (;;) {
    let wake!: () => void; const next = new Promise<void>(resolve => {wake = resolve;});
    const changed = paused.subscribe(wake), closed = paused.subscribeClosed(wake);
    try {
      if (paused.isClosed() || !paused.borrow()) {const result = future.poll(wake); if (result.kind === 'ready') return result.value;}
      await next;
    } finally {changed[Symbol.dispose](); closed[Symbol.dispose]();}
  }
}
export function safeReason(error: OfficialUpdateError): string {
  switch (error.kind) {
    case 'Reqwest': return error.timeout ? '网络请求超时' : error.connect ? '无法连接更新服务' : error.status !== undefined && error.status !== null ? `HTTP ${error.status}` : '更新连接中断，请重试';
    case 'Minisign': case 'Base64': case 'SignatureUtf8': return '更新签名校验失败，未安装';
    case 'Network': if (error.message?.startsWith('Download request failed with status:')) return error.message; break;
    case 'ReleaseNotFound': return '更新服务没有返回有效的版本信息';
    case 'TargetNotFound': case 'TargetsNotFound': return '没有当前平台的更新包';
    case 'Io': return `本地文件操作失败（${error.ioKind}，OS ${error.rawOsError === null ? 'None' : `Some(${error.rawOsError})`}）`;
    case 'EmptyEndpoints': return '更新源未配置（EmptyEndpoints）';
    case 'Serialization': return `更新清单格式错误（JSON 第 ${error.line} 行第 ${error.column} 列）`;
    case 'Semver': return '更新版本号格式错误（Semver）';
    case 'UrlParse': case 'InsecureTransportProtocol': return '更新地址无效或协议不安全（Url/Protocol）';
    case 'AuthenticationFailed': return '安装权限认证失败或已取消（AuthenticationFailed）';
    case 'InvalidUpdaterFormat': case 'BinaryNotFoundInArchive': return '更新包不含有效的应用程序（Format/BinaryNotFound）';
    case 'TempDirNotFound': case 'TempDirNotOnSameMountPoint': case 'FailedToDetermineExtractPath': return '无法准备更新暂存目录（TempDir/ExtractPath）';
    case 'Other': {
      const detail = sanitizeOtherReason(error.message);
      if (detail !== null) return detail;
      break;
    }
  }
  return '更新器无法完成操作，请核对更新配置与安装权限';
}
function sanitizeOtherReason(message: string | undefined): string | null {
  if (typeof message !== 'string') return null;
  const trimmed = message.trim();
  if (trimmed === '') return null;
  // Strip any URL query string or bearer/token-like fragment before exposing to UI.
  const redacted = trimmed.replace(/https?:\/\/[^\s)]+/giu, match => {
    try {
      const parsed = new URL(match);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return '[url]';
    }
  });
  if (/(?:token|secret|password|authorization)\s*[=:]/iu.test(redacted)) return null;
  return redacted.length > 240 ? `${redacted.slice(0, 240)}…` : redacted;
}
export const applicationUpdateStatus = (state: ApplicationUpdate): UpdateStatus => state.status();
export const applicationUpdateCheck = (app: ApplicationUpdatePlatform, state: ApplicationUpdate): Promise<UpdateStatus> => state.check(app);
export const applicationUpdateDownload = (app: ApplicationUpdatePlatform, state: ApplicationUpdate): Promise<UpdateStatus> => state.download(app);
export const applicationUpdatePause = (app: ApplicationUpdatePlatform, state: ApplicationUpdate, paused: boolean): UpdateStatus => state.pause(app, paused);
export const applicationUpdateInstall = (app: ApplicationUpdatePlatform, state: ApplicationUpdate): Promise<UpdateStatus> => state.install(app);
