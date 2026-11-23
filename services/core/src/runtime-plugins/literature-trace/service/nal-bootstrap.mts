import {traceRuntimeError} from '../service-error.mts';
// Original service/nal_bootstrap.rs. Core owns accepted workers, SQL settlement and shutdown mutex.
import {traceError} from '../service-error.mts';
import type {BootstrapInputV1, BootstrapSourceV1, BootstrapProbePreparationV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {NalState} from '@research-assistant/workbench-backend-sdk/nal-state';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import {RuntimePluginError} from '../../index.mts';
import * as bootstrap from '../../literature-nal-bootstrap/index.mts';
import {BootstrapFailure, BootstrapResources} from '../../literature-nal-bootstrap/index.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
import * as errors from './nal-bootstrap/errors.mts';
import * as identities from './nal-bootstrap/identities.mts';
export function allocateBootstrapIdentities(source: BootstrapSourceV1, probes: BootstrapProbePreparationV1) {return identities.allocate(source, probes);}
async function worker<T>(run: () => Promise<T>, unsettled: () => NativeHostError): Promise<T> {const task = new OwnedTask(async () => {try {return {Ok: await run()} as const;} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw unsettled();} if ('Err' in result) throw result.Err; return result.Ok;}
export async function readNalBootstrap(self: LiteratureTraceService, database: SharedDatabase, key: string): Promise<NalState> {try {return await worker(() => bootstrapOwned(self, database, key), () => errors.unknown('关系网络任务未能结算，禁止自动重试。'));} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; cause.packageKey = key; cause.bootstrapOutcome ??= {status: 'notStarted'}; throw cause;}}
async function bootstrapResources(self: LiteratureTraceService, key: string): Promise<BootstrapResources> {
  self.available(); return worker(async () => {const selected = await package_.acceptNalBootstrap(self.catalog, key); try {return await BootstrapResources.load(self.catalog, selected);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; const error = cause; throw traceRuntimeError(error);}}, () => traceError('plugin_host_accept_failed', '关系网络资源核对任务未完成。'));
}
async function bootstrapOwned(self: LiteratureTraceService, database: SharedDatabase, key: string): Promise<NalState> {
  const resources = await bootstrapResources(self, key); if (process.platform === 'win32') throw traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。');
  const slot = await self.hostMutex.acquire(); try {self.available(); let result;
    try {
      const host = await self.ensureHost(key);
      const previous = await worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw errors.owner(cause);} try {try {return await bootstrap.captureSource(guard, resources);} catch (cause) {if (!(cause instanceof BootstrapFailure)) throw cause; throw errors.failure(cause);}} finally {await guard.close();}}, () => errors.bind(host, errors.unknown('关系网络准备读取未能结算，禁止自动重试。'))).catch(cause => {if (!(cause instanceof NativeHostError)) throw cause; throw errors.bind(host, cause);});
      const probesOutput = await catalog(self, host, {kind: 'prepareNalBootstrapProbes', source: structuredClone(previous.source)});
      if (probesOutput.kind !== 'nalBootstrapProbes') throw host.error('plugin_host_response_mismatch', '关系网络探针准备阶段不匹配。');
      const probes = probesOutput.outcome; let allocated; try {allocated = identities.allocate(previous.source, probes);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw errors.bind(host, cause);} try {self.available();} catch (cause) {throw errors.bind(host, cause);}
      const [captured, input] = await worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw errors.owner(cause);} try {let captured; try {captured = await bootstrap.captureFacts(guard, resources, previous, probes, allocated);} catch (cause) {if (!(cause instanceof BootstrapFailure)) throw cause; throw errors.failure(cause);} const input: BootstrapInputV1 = {source: structuredClone(captured.source), probes, facts: structuredClone(captured.facts), identities: allocated}; return [captured, input] as const;} finally {await guard.close();}}, () => errors.bind(host, errors.unknown('关系网络探针读取未能结算，禁止自动重试。'))).catch(cause => {if (!(cause instanceof NativeHostError)) throw cause; throw errors.bind(host, cause);});
      const planOutput = await catalog(self, host, {kind: 'prepareNalBootstrap', input: structuredClone(input)}); if (planOutput.kind !== 'nalBootstrapPlan') throw host.error('plugin_host_response_mismatch', '关系网络提交准备阶段不匹配。'); const plan = planOutput.outcome; try {self.available();} catch (cause) {throw errors.bind(host, cause);}
      // Once accepted, await this same SQL worker before releasing the host mutex.
      const state = await worker(async () => {let guard; try {guard = await database.lock();} catch (cause) {throw errors.owner(cause);} try {try {return await bootstrap.apply(guard, resources, captured, input, plan);} catch (cause) {if (!(cause instanceof BootstrapFailure)) throw cause; throw errors.failure(cause);}} finally {await guard.close();}}, () => errors.bind(host, errors.unknown('关系网络提交任务未能结算，禁止自动重试。'))).catch(cause => {if (!(cause instanceof NativeHostError)) throw cause; throw errors.bind(host, cause);});
      if (self.stopping) {const error = host.error('plugin_host_stopping', '关系网络已提交，应用正在关闭。'); error.bootstrapOutcome = {status: 'committed', revision: state.revision}; throw error;} result = {Ok: state} as const;
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause} as const;} return await self.finishDomain(result);
  } finally {slot.release();}
}
async function catalog(self: LiteratureTraceService, host: NativeHost, input: Parameters<NativeHost['catalogCall']>[0]) {try {return await host.catalogCall(input, 60_000, self.stopped.signal);} catch (cause) {if (self.stopped.signal.aborted) throw host.error('plugin_host_stopping', '应用正在关闭关系网络准备。'); throw cause;}}
