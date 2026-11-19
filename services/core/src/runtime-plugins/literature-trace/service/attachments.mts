// Original literature_trace/service/attachments.rs. One owner spans preparation and accepted Core writes.
import {traceError} from '../service-error.mts';
import {RuntimePluginError} from '../../index.mts';
import {isDeepStrictEqual} from 'node:util';
import type {AttachmentPlanV1, AttachmentPrepareInputV1} from '@research-assistant/workbench-backend-sdk/attachments';
import {attachmentRejectionCode, attachmentRejectionMessage} from '@research-assistant/workbench-backend-sdk/attachments';
import type {Connection} from '../../../storage/connection.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {LiteratureTraceService} from '../service.mts';
import {AttachmentFailure, AttachmentProgress} from '../../literature-attachments/failure.mts';
import {AttachmentResources} from '../../literature-attachments/resources.mts';
import type {AttachmentRequest, AttachmentResult} from '../../literature-attachments/index.mts';
import * as execution from '../../literature-attachments/execute.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import * as package_ from '../../native/package.mts';
import {OwnedTask} from '../../native/owned-task.mts';
const failure = traceError;
async function worker<T>(run: () => Promise<T>, unknown: () => NativeHostError): Promise<T> {
  const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause} as const; throw cause;}});
  let result; try {result = await task.take();} catch {throw unknown();} if ('Err' in result) throw result.Err; return result.Ok;
}
export async function doclingAttachmentPath(owner: LiteratureTraceService, db: Connection, key: string, contentDirectory: string, attachmentId: string): Promise<string> {
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);}
  const packageValue = await package_.acceptAttachments(owner.catalog, key); let resources: AttachmentResources;
  try {resources = await AttachmentResources.loadContentPath(owner.catalog, packageValue);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw failure(cause.code, cause.message).package(key);}
  if (resources.packageKey() !== key) throw failure('plugin_host_response_mismatch', '附件资源不属于本次文献包。').package(key);
  try {return await execution.contentPath(db, contentDirectory, resources, attachmentId);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; throw cause.native().package(key);}
}
export async function attachments(owner: LiteratureTraceService, store: AppStore, key: string, request: AttachmentRequest): Promise<AttachmentResult> {
  try {return await worker(() => attachmentsOwned(owner, store, key, request), () => AttachmentFailure.unknown('execution').native());}
  catch (cause) {
    if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key;
    if (cause.attachments === null) cause.attachments = new AttachmentProgress('preparation').fail(cause.code, cause.message); throw cause;
  }
}
async function attachmentsOwned(owner: LiteratureTraceService, store: AppStore, key: string, request: AttachmentRequest): Promise<AttachmentResult> {
  owner.available(); const lifetime = await owner.doiOperations.read();
  try {
    owner.available();
    const resources = await worker(async () => {
      const selected = await package_.acceptAttachments(owner.catalog, key); let resources: AttachmentResources;
      try {resources = await AttachmentResources.load(owner.catalog, selected);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw failure(cause.code, cause.message);}
      if (resources.packageKey() !== key) throw failure('plugin_host_response_mismatch', '附件资源不属于本次文献包。'); return resources;
    }, () => failure('plugin_host_accept_failed', '附件资源核对任务未完成。'));
    if (process.platform === 'win32') throw failure('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
    if (['read', 'getState', 'isIndexed'].includes(request.kind)) {
      owner.available(); return worker(async () => {try {return await execution.execute(store, resources, request, null);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; throw cause.native();}}, () => AttachmentFailure.unknown('execution').native());
    }
    const slot = await owner.hostMutex.acquire(); let before: readonly [string, string] | null = null;
    try {
      owner.available(); let result;
      try {
        const host = await owner.ensureHost(key); before = host.requestIdentity();
        try {result = {Ok: await runAttachments(owner, host, store, resources, request)} as const;}
        catch (cause) {
          if (cause instanceof NativeHostError) {const identity = host.requestIdentity(); if (identity !== null) {cause.instanceId = identity[0]; if (before?.[0] !== identity[0] || before?.[1] !== identity[1]) cause.requestId = identity[1];}}
          throw cause;
        }
      } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;}
      try {return await owner.finishDomain(result);} catch (cause) {
        if (cause instanceof NativeHostError && before !== null && cause.instanceId === before[0] && cause.requestId === before[1]) cause.requestId = null; throw cause;
      }
    } finally {slot.release();}
  } finally {lifetime.release();}
}
async function ownerProbe(store: AppStore): Promise<void> {
  await worker(async () => {let db; try {db = await store.connection();} catch (cause) {throw new AttachmentProgress('owner').owner(cause).native();} await db.close();}, () => AttachmentFailure.unknown('owner').native());
}
async function runAttachments(owner: LiteratureTraceService, host: NativeHost, store: AppStore, resources: AttachmentResources, request: AttachmentRequest): Promise<AttachmentResult> {
  let input: AttachmentPrepareInputV1 | null = null;
  if (request.kind === 'rename') {await ownerProbe(store); input = {kind: 'rename', request: {itemId: request.itemId, attachmentId: request.attachmentId, displayName: request.displayName}};}
  else if (request.kind === 'saveState') input = {kind: 'saveReadingState', request: {...request.input}};
  let plan: AttachmentPlanV1 | null = null;
  if (input !== null) {
    owner.available(); let output;
    try {output = await host.catalogCall({kind: 'prepareLiteratureAttachment', input}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭附件准备。'); throw cause;}
    if (output.kind !== 'literatureAttachmentPreparation') throw host.error('plugin_host_response_mismatch', '附件准备回复种类不匹配。');
    const outcome = output.outcome;
    if (outcome.status === 'ready' && planMatches(input, outcome.plan)) plan = outcome.plan;
    else if (outcome.status === 'rejected' && isDeepStrictEqual(outcome.input, input)) {
      if (input.kind === 'rename') {
        await worker(async () => {let db; try {db = await store.connection();} catch (cause) {throw new AttachmentProgress('owner').owner(cause).native();}
          try {throw new AttachmentProgress('validation').fail(attachmentRejectionCode(outcome.reason), attachmentRejectionMessage(outcome.reason)).native();} finally {await db.close();}
        }, () => AttachmentFailure.unknown('validation').native());
      }
      throw new AttachmentProgress('validation').fail(attachmentRejectionCode(outcome.reason), attachmentRejectionMessage(outcome.reason)).native();
    } else throw host.error('plugin_host_response_mismatch', '附件准备与本次原输入不匹配。');
  }
  owner.available();
  // This retained task owns the file/SQL write through settlement; waiter abandonment does not abort it.
  return worker(async () => {try {return await execution.execute(store, resources, request, plan);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; throw cause.native();}}, () => AttachmentFailure.unknown('execution').native());
}
function planMatches(input: AttachmentPrepareInputV1, plan: AttachmentPlanV1): boolean {
  if (input.kind === 'rename' && plan.kind === 'rename') return isDeepStrictEqual(input.request, plan.request);
  if (input.kind === 'saveReadingState' && plan.kind === 'saveReadingState') {const value = plan.boundedZoom.toF64(); return isDeepStrictEqual(input.request, plan.request) && Number.isFinite(value) && value >= 0.5 && value <= 3;}
  return false;
}
