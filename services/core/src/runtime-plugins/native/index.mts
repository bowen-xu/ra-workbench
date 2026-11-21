// Original core/runtime_plugins/native/mod.rs, Workbench c54f796.
import type {ImportPreview} from '@research-assistant/workbench-backend-sdk/protocol';
import type {Input, Output} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {RuntimePluginCatalog} from '../index.mts';
import {AsyncMutex, AsyncRwLock, type Lease} from '../../storage/synchronization.mts';
import {NativeHostError} from './diagnostics.mts';
import {NativeProfile} from './profile.mts';
import {CleanupGuard, type CleanupFence} from './retirement.mts';
import {stage, stageFor} from './package.mts';
import {NativeHost} from './transport.mts';
import {deadline, NativeWaitTimeout, OwnedTask} from './owned-task.mts';
export {NativeHostError, NativeTerminationDiagnostic, StorageMutationOutcome} from './diagnostics.mts';
export type {NativeResult, StorageMutationDiagnostic} from './diagnostics.mts';
export {NativeProfile} from './profile.mts';
export {CleanupGuard} from './retirement.mts';
export {SafeDatabaseError} from './safe-database-error.mts';
export {acceptTrashCleanup} from './package.mts';
export type NativePreviewError = NativeHostError;
type WritingCall = {readonly kind: 'legacyPreview' | 'projectPreview'; readonly sourcePath: string} | {readonly kind: 'projectDecision'; readonly input: Input};
type WritingReply = {readonly kind: 'preview'; readonly preview: ImportPreview} | {readonly kind: 'project'; readonly output: DecidedProject};
export interface DecidedProject {readonly output: Output; readonly instanceId: string; readonly requestId: string}
interface SharedProjectRead {readonly lease: Lease<void>; refs: number}
/** The original Arc read guard may cross Core worker and file handoffs. */
export class ProjectOperation implements Disposable {
  private disposed = false;
  private constructor(private readonly shared: SharedProjectRead) {}
  static own(lease: Lease<void>): ProjectOperation {return new ProjectOperation({lease, refs: 1});}
  clone(): ProjectOperation {if (this.disposed) throw new Error('project operation already released'); this.shared.refs++; return new ProjectOperation(this.shared);}
  [Symbol.dispose](): void {if (this.disposed) return; this.disposed = true; if (--this.shared.refs === 0) this.shared.lease.release();}
}
/** One application-owned host and one pending call; original requests are never retried. */
export class NativePreviewService {
  protected readonly hostMutex = new AsyncMutex(undefined);
  protected host: NativeHost | null = null;
  private stopping = false;
  private readonly stopped = new AbortController();
  protected readonly cleanupFailed: CleanupFence = {value: false};
  private readonly projectOperations = new AsyncRwLock();
  constructor(private readonly catalog: RuntimePluginCatalog) {}
  async preview(packageKey: string, sourcePath: string, signal?: AbortSignal): Promise<ImportPreview> {
    signal?.throwIfAborted();
    if (!this.catalog.nativeWritingPreview) throw NativeHostError.new('plugin_host_disabled', '当前组合未启用原生导入预览试点。').package(packageKey);
    const reply = await this.call(packageKey, {kind: 'legacyPreview', sourcePath}, signal); if (reply.kind !== 'preview') throw NativeHostError.new('plugin_host_response_mismatch', '原生导入预览结果种类不匹配。'); return reply.preview;
  }
  async projectDecision(key: string, input: Input, signal?: AbortSignal): Promise<DecidedProject> {
    const reply = await this.call(key, {kind: 'projectDecision', input}, signal); if (reply.kind !== 'project') throw NativeHostError.new('plugin_host_response_mismatch', '写作工程结果种类不匹配。'); return reply.output;
  }
  async projectOperation(key: string, signal?: AbortSignal): Promise<ProjectOperation> {
    const operation = await this.projectOperations.read(signal);
    if (signal?.aborted) {operation.release(); throw signal.reason;}
    if (this.stopping) {operation.release(); throw NativeHostError.forProfile(NativeProfile.WritingProjects, 'plugin_host_stopping', '应用正在关闭原生插件。').package(key);}
    if (this.cleanupFailed.value) {operation.release(); throw NativeHostError.forProfile(NativeProfile.WritingProjects, 'plugin_host_cleanup_blocked', '旧原生实例未确认回收；请重启应用后再试。').package(key);}
    return ProjectOperation.own(operation);
  }
  async projectPreview(key: string, sourcePath: string, signal?: AbortSignal): Promise<ImportPreview> {
    const reply = await this.call(key, {kind: 'projectPreview', sourcePath}, signal); if (reply.kind !== 'preview') throw NativeHostError.new('plugin_host_response_mismatch', '写作导入预览结果种类不匹配。'); return reply.preview;
  }
  private async call(packageKey: string, call: WritingCall, outer?: AbortSignal): Promise<WritingReply> {
    outer?.throwIfAborted();
    if (this.cleanupFailed.value) throw NativeHostError.new('plugin_host_cleanup_blocked', '旧原生实例未确认回收；请重启应用后再试。').package(packageKey);
    if (this.stopping) throw NativeHostError.new('plugin_host_stopping', '应用正在关闭原生插件。');
    if (process.platform === 'win32') throw NativeHostError.new('plugin_host_platform_unsupported', '此平台尚未提供原生插件进程拥有者。');
    const lease = call.kind === 'legacyPreview' ? this.hostMutex.tryAcquire() : await this.hostMutex.acquire(outer);
    if (lease === null) throw NativeHostError.new('plugin_host_busy', '原生导入预览已有在途请求。').package(packageKey);
    try {
      outer?.throwIfAborted();
      if (this.cleanupFailed.value) throw NativeHostError.new('plugin_host_cleanup_blocked', '旧原生实例未确认回收；请重启应用后再试。').package(packageKey);
      if (this.stopping) throw NativeHostError.new('plugin_host_stopping', '应用正在关闭原生插件。');
      const signal = outer === undefined ? this.stopped.signal : AbortSignal.any([this.stopped.signal, outer]);
      try {return await this.callInner(packageKey, call, signal);}
      catch (cause) {
        // Dropping the original caller leaves its poisoned slot for the next
        // explicit call/shutdown. Application stop still owns actual retirement.
        if (outer?.aborted && !this.stopping) throw cause;
        let error = cause instanceof NativeHostError ? cause : this.stopping ? NativeHostError.new('plugin_host_stopping', '应用正在关闭原生插件。') : null;
        if (error === null) throw cause;
        if (this.host !== null && (this.host.isFailed() || this.stopping)) {
          const host = this.host; this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
          try {await host.finishFailed(error, outer); cleanup.finish(error);} finally {cleanup[Symbol.dispose](); await host[Symbol.asyncDispose]();}
        }
        throw error.package(packageKey);
      }
    } finally {lease.release();}
  }
  private async callInner(key: string, call: WritingCall, signal: AbortSignal): Promise<WritingReply> {
    const profile = call.kind === 'legacyPreview' ? NativeProfile.WritingPreview : NativeProfile.WritingProjects;
    if (this.host !== null) {
      if (this.host.packageKey() !== key) throw NativeHostError.new('plugin_host_restart_required', '更换活动原生插件包需要重新启动应用。');
      if (this.host.profile !== profile) throw NativeHostError.forProfile(profile, 'plugin_host_profile_unsupported', '活动写作连接不属于所选协议。');
      if (this.host.isFailed()) {
        const old = this.host; this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
        const diagnostic = NativeHostError.new('plugin_host_cancelled', profile === NativeProfile.WritingPreview ? '上次导入预览已取消，旧连接不可复用。数据库未写入。' : '上次写作调用未完成，旧连接不可复用；请核对原操作。');
        try {await old.finishFailed(diagnostic, signal); cleanup.finish(diagnostic);} finally {cleanup[Symbol.dispose](); await old[Symbol.asyncDispose]();}
        if (diagnostic.cleanupError !== null || diagnostic.terminationError !== null) throw diagnostic;
      }
    }
    if (this.host === null) {
      const staging = new OwnedTask(() => profile === NativeProfile.WritingPreview ? stage(this.catalog, key) : stageFor(this.catalog, key, profile),
        async value => {try {await value.inputDirectory?.[Symbol.asyncDispose]();} finally {try {await value.directory[Symbol.asyncDispose]();} finally {await value.session[Symbol.asyncDispose]();}}}, () => {this.cleanupFailed.value = true;});
      try {await deadline(10_000, async startupSignal => {
        const staged = await staging.take(startupSignal); this.host = profile === NativeProfile.WritingPreview ? NativeHost.spawn(staged, key) : NativeHost.spawnFor(staged, key, profile);
        await this.host.initialize(startupSignal);
      }, signal);} catch (cause) {staging.abort(); if (cause instanceof NativeWaitTimeout) throw NativeHostError.new('plugin_host_startup_timeout', '原生插件准备／启动／握手超过10秒；此请求不会自动重放。'); throw cause;}
    }
    const host = this.host; if (host === null) throw NativeHostError.new('plugin_host_failed', '原生插件实例不可用。');
    if (call.kind === 'projectDecision') {
      const output = await host.projectCall(call.input, 60_000, signal), identity = host.requestIdentity();
      if (identity === null) throw host.error('plugin_host_response_mismatch', '写作结果缺少实际请求身份。');
      return {kind: 'project', output: {output, instanceId: identity[0], requestId: identity[1]}};
    }
    if (call.kind === 'projectPreview') return {kind: 'preview', preview: await host.projectPreviewCall(call.sourcePath, 60_000, signal)};
    const response = await host.request({kind: 'previewImport', sourcePath: call.sourcePath}, 60_000, signal);
    if (response.kind === 'previewImportResult') {if (response.outcome.status === 'success') return {kind: 'preview', preview: response.outcome.preview}; throw host.domainError(response.outcome.error);}
    throw NativeHostError.new('plugin_host_protocol_invalid', '原生插件回复种类与导入预览不匹配。');
  }
  async shutdown(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.stopping = true; this.stopped.abort(NativeHostError.new('plugin_host_stopping', '应用正在关闭原生插件。'));
    const operations = await this.projectOperations.write(signal);
    try {
      const slot = await this.hostMutex.acquire(signal);
      try {signal?.throwIfAborted(); if (this.host !== null) {
        const host = this.host; this.host = null; const cleanup = new CleanupGuard(this.cleanupFailed);
        try {await host.shutdown(signal); signal?.throwIfAborted(); cleanup.finish(null);} catch (cause) {if (cause instanceof NativeHostError) cleanup.finish(cause); throw cause;}
        finally {cleanup[Symbol.dispose](); await host[Symbol.asyncDispose]();}
      }} finally {slot.release();}
      if (this.cleanupFailed.value) {const error = NativeHostError.new('plugin_host_cleanup_blocked', '原生实例或输入未确认收尾；不能报告关闭成功。'); error.addCleanup('先前原生实例或输入清理失败。'); throw error;}
    } finally {operations.release();}
  }
}
export function previewRuntimeManuscriptImport(service: NativePreviewService, packageKey: string, sourcePath: string): Promise<ImportPreview> {return service.preview(packageKey, sourcePath);}
export function previewRuntimeWritingProjectImport(service: NativePreviewService, packageKey: string, sourcePath: string): Promise<ImportPreview> {return service.projectPreview(packageKey, sourcePath);}
