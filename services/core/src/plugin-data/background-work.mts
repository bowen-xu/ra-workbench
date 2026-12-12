import {createHash, randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {OwnedTask, waitOwned} from '../runtime-plugins/native/owned-task.mts';
import {PluginDataError} from './errors.mts';
import {getMetadata} from './participants/core-io.mts';
import {transportJson} from './nested-read.mts';
import type {PluginDataService} from './service.mts';

interface Declaration {readonly name: string; readonly capability: string; readonly start: string; readonly advance: string; readonly inspect: string}
interface Request {readonly packageKey: string; readonly instanceId: string; readonly capability: string; readonly name: string; readonly requestId: string; readonly input: JsonValue}
interface Identity {readonly packageKey: string; readonly capability: string; readonly name: string; readonly workId: string}
interface Entry {readonly identity: Identity; readonly instanceId: string; readonly fingerprint: string; readonly admitted: Promise<Identity>; readonly task: OwnedTask<JsonValue>}
interface Owner {instanceId:string; state:'open'|'closing'|'closed'; retired:Set<string>; settlement?:Promise<void>}
const MAX_EFFECTS = 2;
const MAX_ACTIVE_WORK = 128;
const MAX_OWNER_PACKAGES = 256;
const MAX_RETIRED_OWNERS = 1024;
function invalid(message: string): PluginDataError {return new PluginDataError('plugin_background_work_invalid', message, 'notStarted');}
function unknown(): PluginDataError {return new PluginDataError('plugin_background_work_unknown', '后台工作结果未确认，请核对后再处理。', 'unknown');}
function hash(value: JsonValue): string {return createHash('sha256').update(encodeCanonicalJsonValue(value)).digest('hex');}
function stageId(workId: string, phase: number): string {return `background:${hash({workId,phase})}`;}
function workKey(request: Request): string {return `${request.packageKey}\0${request.capability}\0${request.name}\0${request.requestId}`;}
function object(value: JsonValue): {[key:string]:JsonValue} {if (!isJsonObject(value)) throw invalid('后台工作阶段返回无效。');return value;}
function text(value: JsonValue | undefined): string {if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.includes('\0')) throw invalid('后台工作身份无效。');return value;}

/** Owns accepted plugin work independently of a renderer observation. */
export class PluginBackgroundWork {
  private readonly running = new Map<string, Entry>();
  private readonly byWork = new Map<string, Entry>();
  private readonly owners = new Map<string,Owner>();
  private readonly shutdownAbort = new AbortController();
  private closing = false;
  constructor(private readonly data: PluginDataService) {}

  private async declaration(request: Pick<Request,'packageKey'|'capability'|'name'>): Promise<Declaration> {
    const data = await this.data.declaration(request.packageKey, undefined, {lazyResources: true});
    const found = data?.backgroundWork?.find(item => item.name === request.name && item.capability === request.capability);
    if (!found) throw new PluginDataError('plugin_operation_unavailable', '插件未声明后台工作。', 'notStarted');
    if (!data?.participants.includes('core.http')) throw new PluginDataError('plugin_operation_unavailable', '插件未声明后台工作所需的 HTTP 参与者。', 'notStarted');
    return found;
  }
  private phase(request: Pick<Request,'packageKey'|'capability'>, operation: string, payload: JsonValue, requestId?: string): Promise<JsonValue> {
    return this.data.runBackgroundPhase({...request, operation, payload, ...(requestId === undefined ? {} : {requestId})});
  }
  private async inspect(request: Pick<Request,'packageKey'|'capability'|'name'>, payload: JsonValue): Promise<{[key:string]:JsonValue}> {
    const declaration = await this.declaration(request);
    return object(await this.phase(request, declaration.inspect, payload));
  }
  async start(request: Request, signal?: AbortSignal): Promise<Identity> {
    if (this.closing) throw new PluginDataError('plugin_data_stopping','工作台正在关闭。','notStarted');
    text(request.requestId); text(request.name); text(request.capability); text(request.packageKey); text(request.instanceId);
    const owner = this.owners.get(request.packageKey);
    if (owner?.instanceId !== request.instanceId || owner.state !== 'open')
      throw new PluginDataError('plugin_data_stopping','插件实例未接纳后台工作。','notStarted');
    const fingerprint = hash({capability:request.capability,name:request.name,input:request.input});
    const key = workKey(request), existing = this.running.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new PluginDataError('plugin_operation_request_reused','同一请求标识已用于其他内容。','notStarted');
      return waitOwned(existing.admitted, signal);
    }
    if (this.running.size >= MAX_ACTIVE_WORK) throw new PluginDataError('plugin_background_work_capacity','后台工作数量已达上限。','notStarted');
    const identity: Identity = {packageKey:request.packageKey,capability:request.capability,name:request.name,workId:randomUUID()};
    const admitted = Promise.withResolvers<Identity>();
    const task = new OwnedTask<JsonValue>(async () => {
      const declaration = await this.declaration(request);
      const previous = await this.inspect(request,{requestId:request.requestId});
      if (previous.status === 'unknown' || previous.status === 'active') throw unknown();
      if (previous.status === 'succeeded') {
        if (previous.fingerprint !== fingerprint) throw new PluginDataError('plugin_operation_request_reused','同一请求标识已用于其他内容。','notStarted');
        const replay = {...identity,workId:text(previous.workId)};
        admitted.resolve(replay); return previous.value ?? null;
      }
      if (previous.status !== 'missing' && previous.status !== 'failed') throw invalid('后台工作状态无效。');
      const started = await this.phase(request,declaration.start,{requestId:request.requestId,workId:identity.workId,fingerprint,input:request.input},stageId(identity.workId,0));
      // The start transaction has committed by now. A malformed return must
      // not claim that the operation never started.
      let stage: {[key:string]:JsonValue};
      try {stage = object(started);} catch {throw unknown();}
      if (stage.kind === 'active') throw unknown();
      if (stage.kind === 'done' || stage.kind === 'failed') {
        // Another owner can settle between inspect and the atomic start. The
        // transaction's durable identity, not our proposed UUID, is the ticket.
        let settled: {[key:string]:JsonValue};
        try {settled = await this.inspect(request,{requestId:request.requestId});} catch {throw unknown();}
        if (settled.fingerprint !== fingerprint || (settled.status !== 'succeeded' && settled.status !== 'failed')) throw unknown();
        let workId: string; try {workId = text(settled.workId);} catch {throw unknown();}
        admitted.resolve({...identity,workId});
        if (settled.status === 'failed') {
          let failure: PluginDataError; try {failure = this.domainFailure(settled);} catch {throw unknown();}
          throw failure;
        }
        return settled.value ?? null;
      }
      admitted.resolve(identity);
      try {
        for (let phase=1;phase<=MAX_EFFECTS;phase++) {
          if (this.shutdownAbort.signal.aborted) throw unknown();
          if (stage.kind === 'done') return stage.value ?? null;
          if (stage.kind === 'failed') throw this.domainFailure(stage);
          if (stage.kind !== 'http' || stage.workId !== identity.workId || !isJsonObject(stage.request)) throw invalid('后台工作步骤无效。');
          // Ordinary plugin results can contain exact-decoded integer tokens.
          // Apply the same safe-number conversion as the participant bridge.
          const response = await waitOwned(getMetadata(transportJson(stage.request, 1)), this.shutdownAbort.signal);
          if (this.shutdownAbort.signal.aborted) throw unknown();
          stage = object(await this.phase(request,declaration.advance,{workId:identity.workId,phase,response},stageId(identity.workId,phase)));
        }
        if (stage.kind === 'done') return stage.value ?? null;
        if (stage.kind === 'failed') throw this.domainFailure(stage);
        throw invalid('后台工作步骤超过上限。');
      } catch (cause) {
        if (cause instanceof PluginDataError && cause.outcome === 'committed') throw cause;
        throw unknown();
      }
    });
    const entry: Entry = {identity,instanceId:request.instanceId,fingerprint,admitted:admitted.promise,task};
    this.running.set(key,entry); this.byWork.set(identity.workId,entry);
    const release = () => {
      if (this.running.get(key) === entry) this.running.delete(key);
      if (this.byWork.get(identity.workId) === entry) this.byWork.delete(identity.workId);
    };
    // Release before observers resume, so retrying a confirmed failure can
    // create a fresh attempt instead of rejoining the already failed one.
    void task.promise.then(release, cause => {admitted.reject(cause); release();});
    return waitOwned(admitted.promise, signal);
  }
  async wait(identity: Identity, signal?: AbortSignal): Promise<JsonValue> {
    const entry = this.byWork.get(identity.workId);
    if (entry && entry.identity.packageKey === identity.packageKey && entry.identity.capability === identity.capability && entry.identity.name === identity.name)
      return entry.task.take(signal);
    const state = await waitOwned(this.inspect(identity,{workId:identity.workId}),signal);
    if (state.status === 'succeeded') return state.value ?? null;
    if (state.status === 'failed') {
      let failure: PluginDataError; try {failure = this.domainFailure(state);} catch {throw unknown();}
      throw failure;
    }
    if (state.status === 'active' || state.status === 'unknown') throw unknown();
    throw new PluginDataError('plugin_background_work_not_found','后台工作不存在。','notStarted');
  }
  private domainFailure(stage: {[key:string]:JsonValue}): PluginDataError {
    const error = object(stage.error ?? null), code = text(error.code);
    const message = error.message;
    if (typeof message !== 'string' || message.length === 0 || message.length > 2048) throw invalid('后台工作错误消息无效。');
    const details = error.details === undefined ? {} : object(error.details);
    if (Object.keys(details).some(key => ['code','message','outcome'].includes(key))) throw invalid('后台工作错误详情无效。');
    return new PluginDataError(code,message,'committed',details);
  }
  async shutdown(timeoutMs = 5_000): Promise<void> {
    this.closing = true;
    if (!this.shutdownAbort.signal.aborted) {
      this.shutdownAbort.abort();
    }
    const tasks = [...this.running.values()].map(entry => entry.task.promise);
    if (tasks.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  /** Instance identifiers fence late lifecycle messages; they are not an
   * authentication token and do not sandbox code sharing the renderer. */
  openPackage(packageKey: string, instanceId: string): void {
    text(packageKey); text(instanceId);
    if (this.closing) throw new PluginDataError('plugin_data_stopping','工作台正在关闭。','notStarted');
    const owner = this.owners.get(packageKey);
    if (owner === undefined) {
      if (this.owners.size >= MAX_OWNER_PACKAGES) throw new PluginDataError('plugin_background_work_capacity','插件后台实例数量已达上限，请重启工作台。','notStarted');
      this.owners.set(packageKey,{instanceId,state:'open',retired:new Set()}); return;
    }
    if (owner.instanceId === instanceId && owner.state === 'open') return;
    if (owner.state !== 'closed' || owner.retired.has(instanceId))
      throw new PluginDataError('plugin_background_instance_stale','插件后台实例已关闭或尚未完成关闭。','notStarted');
    if (owner.retired.size >= MAX_RETIRED_OWNERS)
      throw new PluginDataError('plugin_background_work_capacity','插件后台实例次数已达上限，请重启工作台。','notStarted');
    owner.instanceId = instanceId; owner.state = 'open'; delete owner.settlement;
  }
  async closePackage(packageKey: string, instanceId: string): Promise<void> {
    text(packageKey); text(instanceId);
    const owner = this.owners.get(packageKey);
    if (owner === undefined || owner.instanceId !== instanceId)
      throw new PluginDataError('plugin_background_instance_stale','插件后台实例已变化。','notStarted');
    if (owner.state === 'closed') return;
    if (owner.state === 'closing') return owner.settlement;
    owner.state = 'closing';
    owner.settlement = (async () => {
      await Promise.allSettled([...this.running.values()].filter(entry => entry.identity.packageKey === packageKey && entry.instanceId === instanceId).map(entry => entry.task.promise));
      owner.state = 'closed'; owner.retired.add(instanceId);
    })();
    return owner.settlement;
  }
}
