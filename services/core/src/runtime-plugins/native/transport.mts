// Original core/runtime_plugins/native/transport.rs, Workbench c54f796.
import {randomUUID} from 'node:crypto';
import {FrameDecoder} from '@research-assistant/agent-core/mcp';
import * as writing from '@research-assistant/workbench-backend-sdk/protocol';
import * as literature from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import * as projects from '@research-assistant/workbench-backend-sdk/project-files-protocol';
import type {Input as ProjectInput, Output as ProjectOutput} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {CatalogInput, CatalogOutput, CatalogOperation} from '@research-assistant/workbench-backend-sdk/catalog';
import {OutputStream, PipeProcess, type PipeInput, type ProcessError, type ProcessSpec} from '../../agent/process.mts';
import {InputCleanup, type InputLease} from '../literature-trace/input.mts';
import {NativeHostError, NativeTerminationDiagnostic} from './diagnostics.mts';
import {NativeProfile} from './profile.mts';
import type {StagedHost} from './package.mts';
import {WireRequest, type WireResponse} from './wire.mts';
import {OwnedTask, deadline, NativeWaitTimeout} from './owned-task.mts';
import * as inputs from './transport/inputs.mts';
import * as catalog from './transport/catalog.mts';
import * as projectCalls from './transport/projects.mts';
import {exchange} from './transport/exchange.mts';
export type NativeInput = {readonly kind: 'trace'; readonly input: literature.SnapshotInput} | {readonly kind: 'catalog'; readonly input: CatalogInput} | {readonly kind: 'projects'; readonly input: ProjectInput};
export class NativeHost implements AsyncDisposable {
  readonly decoder: FrameDecoder;
  readonly instanceId = randomUUID();
  lastRequestId: string | null = null;
  stderrBytes = 0;
  failed = false;
  readonly inputCleanup = new InputCleanup();
  inputLease: InputLease | null = null;
  inputStaging: OwnedTask<readonly [InputLease, literature.SnapshotRef]> | null = null;
  outputReading: OwnedTask<WireResponse> | null = null;
  payloadInflight = false;
  private disposed = false;
  /** Original cfg(test) settlement observation; no process outcome is supplied by this hook. */
  protected afterFailedSettlement?: (signal?: AbortSignal) => Promise<void>;
  protected constructor(readonly process: PipeProcess, readonly input: PipeInput, public staged: StagedHost | null, readonly key: string, readonly profile: NativeProfile) {
    this.decoder = FrameDecoder.withMaxFrameBytes(NativeProfile.maxFrameBytes(profile));
  }
  static spawn(staged: StagedHost, key: string): NativeHost {return this.spawnFor(staged, key, NativeProfile.Preview);}
  static spawnFor(staged: StagedHost, key: string, profile: NativeProfile): NativeHost {
    if (staged.profile !== profile) throw NativeHostError.forProfile(profile, 'plugin_host_profile_unsupported', '原生插件资源不属于所选执行协议。').package(key);
    // Migrated Node host bundles use a portable `#!/usr/bin/env node` shebang.
    // Run them with Core's own runtime (`ELECTRON_RUN_AS_NODE=1` under Electron)
    // so GUI-launched `.app` bundles work without `node` on PATH, while keeping
    // the child environment otherwise empty. Native binaries keep direct exec.
    const nodeScript = staged.nodeScript === true;
    const environment = new Map<string, string>();
    if (process.env.PATH !== undefined) environment.set('PATH', process.env.PATH);
    if (nodeScript && 'electron' in process.versions) environment.set('ELECTRON_RUN_AS_NODE', '1');
    const hostArguments = profile === NativeProfile.ProjectFiles ? ['--project-files-v2'] : [];
    const spec: ProcessSpec = {
      program: nodeScript ? process.execPath : staged.executable,
      arguments: nodeScript ? [staged.executable, ...hostArguments] : hostArguments,
      directory: (staged.inputDirectory ?? staged.directory).path(),
      environment,
    };
    try {const [process, input] = PipeProcess.spawn(spec); return new this(process, input, staged, key, profile);}
    catch (cause) {throw NativeHostError.forProfile(profile, 'plugin_host_spawn_failed', String(cause)).package(key);}
  }
  packageKey(): string {return this.key;}
  isFailed(): boolean {return this.failed || this.inputCleanup.failure() !== null;}
  requestIdentity(): readonly [string, string] | null {return this.lastRequestId === null ? null : [this.instanceId, this.lastRequestId];}
  async initialize(signal?: AbortSignal): Promise<void> {
    const request = this.profile === NativeProfile.Preview ? this.writingRequest({kind: 'initialize'}) : this.profile === NativeProfile.ProjectFiles ? this.projectRequest({kind: 'initialize'}) : this.literatureRequest({kind: 'initialize'});
    const response = await this.exchange(request, null, 10_000, signal);
    if (!((response.kind === 'writing' || response.kind === 'literature' || response.kind === 'projectBody') && response.body.kind === 'initialized')) throw this.error('plugin_host_protocol_invalid', '原生插件未确认初始化。');
  }
  poison(): void {this.failed = true; this.input.close(); try {this.process.terminate();} catch { /* Collected during bounded cleanup. */ }}
  error(code: string, message: string): NativeHostError {
    const error = NativeHostError.forProfile(this.profile, code, message).package(this.key); error.instanceId = this.instanceId; error.requestId = this.lastRequestId;
    const exit = this.process.exit(); if (exit !== null) {error.exitCode = exit.code; error.signal = exit.signal;} return error;
  }
  domainError(failure: writing.PreviewFailure): NativeHostError {
    return this.error(failure.code, failure.message);
  }
  writingRequest(body: writing.RequestBody): WireRequest {return new WireRequest({kind: 'writing', request: {protocolVersion: writing.PROTOCOL_VERSION, pluginId: writing.PLUGIN_ID,
    packageKey: this.key, instanceId: this.instanceId, requestId: randomUUID(), body}});}
  literatureRequest(body: literature.RequestBody): WireRequest {return new WireRequest({kind: 'literature', request: {protocolVersion: literature.PROTOCOL_VERSION, pluginId: literature.PLUGIN_ID,
    packageKey: this.key, instanceId: this.instanceId, requestId: randomUUID(), body}});}
  projectRequest(body: projects.RequestBody): WireRequest {return new WireRequest({kind: 'projects', request: {protocolVersion: projects.PROTOCOL_VERSION, pluginId: projects.PLUGIN_ID,
    packageKey: this.key, instanceId: this.instanceId, requestId: randomUUID(), body}});}
  async request(body: writing.RequestBody, waitMs: number, signal?: AbortSignal): Promise<writing.ResponseBody> {
    if (this.profile !== NativeProfile.Preview) throw this.error('plugin_host_profile_unsupported', '当前原生实例不接受写作协议。');
    const response = await this.exchange(this.writingRequest(body), null, waitMs, signal); if (response.kind !== 'writing') throw this.error('plugin_host_protocol_invalid', '原生插件回复协议不匹配。'); return response.body;
  }
  async decideNoteTrace(input: literature.SnapshotInput, waitMs: number, signal?: AbortSignal): Promise<literature.TraceDecision> {
    if (this.profile !== NativeProfile.SourceTrace) throw this.error('plugin_host_profile_unsupported', '当前原生实例不接受文献协议。');
    const response = await this.exchange(this.literatureRequest({kind: 'initialize'}), {kind: 'trace', input}, waitMs, signal);
    if (response.kind !== 'literature' || response.body.kind !== 'noteTraceDecision') throw this.error('plugin_host_protocol_invalid', '原生插件回复种类与文献决定不匹配。'); return response.body.decision;
  }
  exchange(request: WireRequest, snapshot: NativeInput | null, waitMs: number, signal?: AbortSignal): Promise<WireResponse> {return exchange(this, request, snapshot, waitMs, signal);}
  stageInput(request: WireRequest, input: NativeInput, signal?: AbortSignal): Promise<void> {return inputs.stageInput(this, request, input, signal);}
  clearInput(): Promise<string | null> {return inputs.clearInput(this);}
  finishInput(): Promise<void> {return inputs.finishInput(this);}
  catalogCall(input: CatalogInput, waitMs: number, signal?: AbortSignal): Promise<CatalogOutput> {return catalog.catalogCall(this, input, waitMs, signal);}
  readCatalogResponse(response: WireResponse, operation: CatalogOperation, signal?: AbortSignal): Promise<WireResponse> {return catalog.readCatalogResponse(this, response, operation, signal);}
  finishPayloadRead(): Promise<void> {return catalog.finishPayloadRead(this);}
  projectCall(input: ProjectInput, waitMs: number, signal?: AbortSignal): Promise<ProjectOutput> {return projectCalls.projectCall(this, input, waitMs, signal);}
  projectPreviewCall(sourcePath: string, waitMs: number, signal?: AbortSignal): Promise<writing.ImportPreview> {return projectCalls.projectPreviewCall(this, sourcePath, waitMs, signal);}
  readProjectResponse(response: WireResponse, expected: ProjectInput, signal?: AbortSignal): Promise<WireResponse> {return projectCalls.readProjectResponse(this, response, expected, signal);}
  protected async drain(strictProtocolTail: boolean): Promise<void> {
    try {await deadline(2000, async signal => {
      while (true) {
        let chunk; try {chunk = await this.process.nextOutput(signal);} catch (cause) {if (signal.aborted) throw signal.reason; throw this.error('plugin_host_cleanup_failed', String(cause));}
        if (chunk === null) return;
        if (strictProtocolTail && chunk.stream === OutputStream.Stdout) throw this.error('plugin_host_protocol_invalid', '原生插件在关闭确认后发送了额外输出。');
        if (strictProtocolTail && chunk.stream === OutputStream.Stderr) {this.stderrBytes += chunk.bytes.length; if (this.stderrBytes > 16 * 1024) throw this.error('plugin_host_output_limit', '原生插件超出诊断输出预算；原始输出未保存。');}
      }
    });} catch (cause) {if (cause instanceof NativeWaitTimeout) throw this.error('plugin_host_cleanup_timeout', '原生插件尚未完成排空／回收；不能确认收尾成功。'); throw cause;}
  }
  protected terminateFailed(): void {this.process.terminate();}
  async finishFailed(error: NativeHostError, signal?: AbortSignal): Promise<void> {
    this.failed = true; this.input.close(); await this.finishInput(); const cleanup = await this.clearInput(); if (cleanup !== null) error.addCleanup(cleanup);
    const hadCachedExit = this.process.exit() !== null; let termination: ProcessError | null = null;
    try {this.terminateFailed();} catch (cause) {termination = cause as ProcessError;}
    const diagnostic = termination === null ? null : NativeTerminationDiagnostic.fromInitialGroupTermination(termination, hadCachedExit);
    let drainError: unknown = null; try {await this.drain(false);} catch (cause) {drainError = cause;}
    let inputError: string | null = null; if (this.process.exit() !== null) {this.payloadInflight = false; inputError = await this.clearInput();}
    if (diagnostic !== null && error.cleanupError === null && drainError === null && inputError === null) {if (error.terminationError === null) error.terminationError = diagnostic;}
    else if (termination !== null) error.addCleanup(String(termination));
    if (drainError !== null) error.addCleanup(String(drainError)); if (inputError !== null) error.addCleanup(inputError);
    const detail = this.error(error.code, error.message); error.instanceId = detail.instanceId; error.requestId = detail.requestId; error.exitCode = detail.exitCode; error.signal = detail.signal;
    await this.afterFailedSettlement?.(signal); signal?.throwIfAborted();
  }
  async shutdown(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.isFailed()) {const error = this.error('plugin_host_connection_failed', '原生插件连接已失效。数据未重放。'); await this.finishFailed(error, signal); if (error.cleanupError !== null || error.terminationError !== null) throw error; return;}
    const request = this.profile === NativeProfile.Preview ? this.writingRequest({kind: 'shutdown'}) : this.profile === NativeProfile.ProjectFiles ? this.projectRequest({kind: 'shutdown'}) : this.literatureRequest({kind: 'shutdown'});
    try {await this.exchange(request, null, 2000, signal);} catch (cause) {if (cause instanceof NativeHostError) await this.finishFailed(cause, signal); throw cause;}
    this.input.close(); try {await this.drain(true);} catch (cause) {if (cause instanceof NativeHostError) await this.finishFailed(cause, signal); throw cause;}
    const exit = this.process.exit(); if (exit !== null && exit.code !== 0) throw this.error('plugin_host_exit_failed', '原生插件关闭后返回非零退出状态。');
    signal?.throwIfAborted();
  }
  async [Symbol.asyncDispose](): Promise<void> {
    if (this.disposed) return; this.disposed = true; await this.clearInput(); this.inputStaging?.abort(); this.outputReading?.abort(); this.input.close();
    try {this.process.terminate();} catch { /* Original Drop collects no new success evidence. */ }
    const staged = this.staged; this.staged = null;
    try {if (staged !== null) {
      if (this.process.exit() === null) {staged.directory.keep(); if (this.payloadInflight) staged.inputDirectory?.keep();}
      try {await staged.inputDirectory?.[Symbol.asyncDispose]();} finally {try {await staged.directory[Symbol.asyncDispose]();} finally {await staged.session[Symbol.asyncDispose]();}}
    }} finally {this.process[Symbol.dispose]();}
  }
}
