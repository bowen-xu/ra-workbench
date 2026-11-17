// Original literature_trace/input.rs. One request's private input/result lease.
import {openSync, closeSync, writeSync, fsyncSync, fchmodSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {writeJson, PayloadError, type ErrorKind} from '@research-assistant/workbench-backend-sdk/streaming-payload';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import * as trace from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {CatalogInputSerde, type CatalogInput} from '@research-assistant/workbench-backend-sdk/catalog';
import * as projects from '@research-assistant/workbench-backend-sdk/writing-projects-protocol';
import {InputSerde, type Input} from '@research-assistant/workbench-backend-sdk/writing-project';
import {ioKind} from '../../agent/process.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export class InputCleanup {
  private failed = false; private cause: string | null = null;
  record(cause: string): void {this.cause = cause; this.failed = true;}
  failure(): string | null {return this.failed ? `原生输入清理失败：${this.cause ?? 'Other'}` : null;}
}
interface PayloadIdentity {readonly profile: NativeProfile; readonly packageKey: string; readonly instanceId: string; readonly requestId: string; readonly inputHandle: string; readonly resultHandle: string | null}
export class InputLease implements AsyncDisposable {
  private constructor(private path: string | null, private resultPath: string | null, private readonly cleanup: InputCleanup) {}
  static stage(directory: string, request: trace.Request, input: trace.SnapshotInput, cleanup: InputCleanup): readonly [InputLease, trace.SnapshotRef] {return InputLease.stageLiterature(directory, request, input, 'trace', trace.SnapshotInputSerde, cleanup);}
  static stageCatalog(directory: string, request: trace.Request, input: CatalogInput, cleanup: InputCleanup): readonly [InputLease, trace.SnapshotRef] {return InputLease.stageLiterature(directory, request, input, 'catalog', CatalogInputSerde, cleanup);}
  private static stageLiterature<T>(directory: string, request: trace.Request, input: T, kind: 'trace' | 'catalog', codec: Serde<T>, cleanup: InputCleanup): readonly [InputLease, trace.SnapshotRef] {
    return InputLease.stageValue(directory, {profile: NativeProfile.NoteTraceDecision, packageKey: request.packageKey, instanceId: request.instanceId, requestId: request.requestId,
      inputHandle: kind === 'trace' ? trace.snapshotHandle(request.requestId) : trace.catalogInputHandle(request.requestId), resultHandle: kind === 'trace' ? null : trace.catalogResultHandle(request.requestId)}, input, codec, cleanup);
  }
  static stageProjects(directory: string, request: projects.Request, input: Input, cleanup: InputCleanup): readonly [InputLease, trace.SnapshotRef] {
    return InputLease.stageValue(directory, {profile: NativeProfile.WritingProjects, packageKey: request.packageKey, instanceId: request.instanceId, requestId: request.requestId,
      inputHandle: projects.inputHandle(request.requestId), resultHandle: projects.resultHandle(request.requestId)}, input, InputSerde, cleanup);
  }
  /** Same opened descriptor is serialized, synced and made read-only before handoff. */
  private static stageValue<T>(directory: string, identity: PayloadIdentity, input: T, codec: Serde<T>, cleanup: InputCleanup): readonly [InputLease, trace.SnapshotRef] {
    const failure = (kind: string) => NativeHostError.forProfile(identity.profile, 'plugin_host_snapshot_stage_failed', `原生输入准备失败：${kind}`).package(identity.packageKey);
    const path = join(directory, identity.inputHandle); let descriptor: number;
    try {descriptor = openSync(path, 'wx', 0o600);} catch (cause) {throw failure(ioKind(cause));}
    const lease = new InputLease(path, identity.resultHandle === null ? null : join(directory, identity.resultHandle), cleanup);
    try {
      // writeSync has no userspace buffer; durability remains the explicit fsync below.
      const sink = {write(bytes: Uint8Array): number {try {return writeSync(descriptor, bytes);} catch (cause) {throw Object.assign(cause as object, {kind: ioKind(cause)});}}, flush(): void {}};
      let digest;
      try {[, digest] = writeJson(sink, input, codec);} catch (cause) {const detail = cause instanceof PayloadError ? cause.failure : null; throw failure(detail?.kind === 'Serialization' || detail?.kind === 'Io' ? detail.ioKind : 'InvalidData');}
      try {fsyncSync(descriptor); fchmodSync(descriptor, 0o400);} catch (cause) {throw failure(ioKind(cause));}
      return [lease, {relativeHandle: identity.inputHandle, byteSize: digest.byteSize, sha256: digest.sha256, packageKey: identity.packageKey, instanceId: identity.instanceId, requestId: identity.requestId}];
    } catch (cause) {try {lease.clear();} catch { /* Failure is retained by the shared cleanup owner. */ } throw cause;} finally {closeSync(descriptor);}
  }
  clear(): void {
    let failure: ErrorKind | null = null;
    for (const slot of ['path', 'resultPath'] as const) {
      const path = this[slot]; if (path === null) continue; this[slot] = null;
      try {unlinkSync(path);} catch (cause) {if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue; const kind = ioKind(cause); this[slot] = path; this.cleanup.record(kind); failure = kind;}
    }
    if (failure !== null) throw Object.assign(new Error(failure), {kind: failure});
  }
  async [Symbol.asyncDispose](): Promise<void> {try {await this.clear();} catch { /* Original Drop leaves cleanup evidence with the owning host. */ }}
}
