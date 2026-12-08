/** One existing backend operation without a SQL transaction or participant dispatcher. */
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {PluginBackend} from './backend.mts';
import {PluginDataError} from './errors.mts';
import type {PluginData} from './declaration.mts';
import {BackendSlot, transportJson} from './nested-read.mts';
import {ModelTransformError, type ModelTransformCall} from './model-transforms.mts';

interface Host {
  readonly catalog: RuntimePluginCatalog;
  readonly deadlineMs: number;
  declaration(key: string): Promise<PluginData | undefined>;
  slot(key: string): BackendSlot;
  environment(pluginId: string): Promise<ReadonlyMap<string, string>>;
  available(data: PluginData): void;
}
export async function runPureTransform(host: Host, request: ModelTransformCall): Promise<JsonValue> {
  const data = await host.declaration(request.packageKey);
  const transform = data?.modelTransforms?.find(value => value.name === request.name && value.capability === request.capability);
  if (data === undefined || transform === undefined)
    throw new ModelTransformError('plugin_model_transform_unavailable', '插件没有声明本次模型变换。', {packageKey: request.packageKey, name: request.name, phase: request.phase});
  const operation = transform[request.phase], declared = data.operations.get(operation);
  if (declared?.access !== 'read' || declared.capability !== request.capability || declared.encoding !== undefined)
    throw new ModelTransformError('plugin_model_transform_unavailable', '模型变换不是已声明的普通 JSON 只读阶段。', {packageKey: request.packageKey, operation});
  host.available(data);
  const timeout = AbortSignal.timeout(host.deadlineMs), signal = request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
  const id = randomUUID();
  const failure = (code: string, message: string, cause?: unknown) => new ModelTransformError(code, message,
    {packageKey: data.packageKey, pluginId: data.pluginId, name: request.name, phase: request.phase, operation, transformRequestId: id},
    cause === undefined ? undefined : {cause});
  const cancelled = () => request.signal?.aborted
    ? failure('plugin_model_transform_cancelled', '插件模型变换已取消。')
    : failure('plugin_model_transform_timeout', '插件模型变换未在期限内完成。');
  const deadline = Date.now() + host.deadlineMs;
  return host.slot(data.packageKey).run(async slot => {
    let backend = slot.backend;
    try {
      if (signal.aborted) throw cancelled();
      host.available(data);
      const selected = await host.catalog.discoverSelection();
      if (!selected.complete || !selected.listing.packages.some(value => value.packageKey === data.packageKey))
        throw failure('plugin_model_transform_unavailable', '本次模型变换不属于已确认的启动提供方。');
      if (backend === undefined || !backend.usable) {
        await backend?.[Symbol.asyncDispose]();
        slot.backend = undefined;
        const environment = await host.environment(data.pluginId);
        if (signal.aborted) throw cancelled();
        backend = await PluginBackend.start(host.catalog, data, environment, signal,
          owner => {backend = owner; slot.backend = owner;});
        slot.backend = backend;
      }
      if (signal.aborted) throw cancelled();
      host.available(data);
      await backend.send({type: 'operation', id, operation, access: 'read', payload: transportJson(request.payload, data.backendProtocol!)}, signal);
      const result = await backend.receive(deadline, signal);
      if (signal.aborted) throw cancelled();
      if (result.type === 'complete' && result.id === id) {
        transportJson(result.result, 1);
        return result.result;
      }
      if (result.type === 'fail' && result.id === id)
        throw failure('plugin_model_transform_failed', '插件模型变换未完成。');
      throw failure('plugin_model_transform_protocol_invalid', '纯模型变换不得请求数据、参与者或其他调用身份。');
    } catch (cause) {
      let cleanupFailure: unknown;
      if (backend !== undefined) {
        backend.end();
        try {
          await backend[Symbol.asyncDispose]();
          if (slot.backend === backend) slot.backend = undefined;
        } catch (cleanup) {cleanupFailure = cleanup;}
      }
      const original = signal.aborted ? cancelled() : cause instanceof ModelTransformError ? cause
        : cause instanceof PluginDataError ? failure(cause.code, cause.message, cause)
        : failure('plugin_model_transform_failed', '插件模型变换无法完成。', cause);
      if (cleanupFailure !== undefined) throw new ModelTransformError(original.code, original.message,
        {...original.details, backendCleanupUnconfirmed: true}, {cause: new AggregateError([original, cleanupFailure], 'plugin backend cleanup unconfirmed')});
      throw original;
    }
  }, {signal, cancelled});
}
