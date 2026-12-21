/** One existing backend operation without a SQL transaction or participant dispatcher. */
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError} from './errors.mts';
import type {PluginData} from './declaration.mts';
import {transportJson} from './nested-read.mts';
import {ModelTransformError, type ModelTransformCall} from './model-transforms.mts';
import {BackendCleanupUnconfirmed, type PluginBackendScheduler} from './slot-scheduler.mts';

interface Host {
  readonly scheduler: PluginBackendScheduler;
  readonly deadlineMs: number;
  declaration(key: string): Promise<PluginData | undefined>;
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
  const mapped = (cause: unknown): ModelTransformError => signal.aborted ? cancelled() : cause instanceof ModelTransformError ? cause
    : cause instanceof PluginDataError ? failure(cause.code, cause.message, cause)
    : failure('plugin_model_transform_failed', '插件模型变换无法完成。', cause);
  try {
    // The scheduler confirms the startup selection and resolves the SQL-free
    // environment before entering the slot; the callback sees only the backend.
    return await host.scheduler.withPureTransformSlot(data, {signal, deadlineMs: host.deadlineMs, cancelled,
      unselected: () => failure('plugin_model_transform_unavailable', '本次模型变换不属于已确认的启动提供方。')}, async backend => {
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
    });
  } catch (cause) {
    if (cause instanceof BackendCleanupUnconfirmed) {
      const original = mapped(cause.original);
      throw new ModelTransformError(original.code, original.message, {...original.details, backendCleanupUnconfirmed: true},
        {cause: new AggregateError([original, cause.cleanup], 'plugin backend cleanup unconfirmed')});
    }
    throw mapped(cause);
  }
}
