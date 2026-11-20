import {traceRuntimeError} from '../service-error.mts';
// Original service/bibliography.rs. Borrowed writing transactions retain the same host and outer read gate.
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {Resources} from '../../literature-bibliography.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
export interface DecidedBibliography {output: CatalogOutput; instanceId: string; requestId: string}
export async function bibliographyOperation(owner: LiteratureTraceService, key: string) {const guard = await owner.doiOperations.read(); try {owner.available(); return guard;} catch (cause) {guard.release(); if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);}}
export async function bibliographyResources(owner: LiteratureTraceService, key: string): Promise<Resources> {
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);} const task = new OwnedTask(async () => {try {const selected = await package_.acceptCatalog(owner.catalog, key); try {return {Ok: await Resources.load(owner.catalog, selected)} as const;} catch (cause) {throw traceRuntimeError(cause).package(key);}} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw LiteratureTraceService.error('plugin_host_accept_failed', '文献书目来源资源核对任务未结算。');} if ('Err' in result) throw result.Err; return result.Ok;
}
export async function bibliographyCall(owner: LiteratureTraceService, key: string, input: CatalogInput): Promise<DecidedBibliography> {
  const accepted = input.kind === 'bibliographySearch' || input.kind === 'planBibliographyCandidates' || input.kind === 'project' && input.input.request.kind === 'get' && input.input.items.length === 1; if (!accepted) throw LiteratureTraceService.error('plugin_host_profile_unsupported', '书目来源只接纳候选计划与已有题录投影。'); if (process.platform === 'win32') throw LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。').package(key);
  const slot = await owner.hostMutex.acquire(); try {try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);} let result; try {const host = await owner.ensureHost(key), output = await host.catalogCall(input, 60_000), identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '文献书目结果缺少实际请求身份。'); result = {Ok: {output, instanceId: identity[0], requestId: identity[1]}} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;} try {return await owner.finishDomain(result);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);}} finally {slot.release();}
}
