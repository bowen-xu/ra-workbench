/** Snapshot-selected, stateless package transforms. No model or SQL owner crosses this port. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginData} from './declaration.mts';

export type ModelTransformPhase = 'prepare' | 'parse';
export interface ModelTransformCall {
  readonly packageKey: string;
  readonly capability: string;
  readonly name: string;
  readonly phase: ModelTransformPhase;
  readonly payload: JsonValue;
  readonly signal?: AbortSignal;
}
export interface ModelTransformBinding {
  readonly packageKey: string;
  readonly pluginId: string;
  readonly capability: string;
  readonly name: string;
}
export interface ModelTransformSource {
  select(capability: string, name: string): ModelTransformBinding | null;
  run(binding: ModelTransformBinding, phase: ModelTransformPhase, payload: JsonValue, signal?: AbortSignal): Promise<JsonValue>;
}
/** This diagnostic describes a transform, never a model or database outcome. */
export class ModelTransformError extends Error {
  constructor(readonly code: string, message: string, readonly details: Readonly<Record<string, JsonValue>> = {}, options?: ErrorOptions) {
    super(message, options); this.name = 'ModelTransformError';
  }
  toJSON(): JsonValue {return {code: this.code, message: this.message, ...this.details};}
}
export function modelTransformSource(data: readonly PluginData[], complete: boolean,
  run: (request: ModelTransformCall) => Promise<JsonValue>): ModelTransformSource {
  const bindings = new Map<string, ModelTransformBinding[]>();
  const key = (capability: string, name: string) => `${capability}\0${name}`;
  for (const item of data) for (const transform of item.modelTransforms ?? []) {
    const binding = Object.freeze({packageKey: item.packageKey, pluginId: item.pluginId, capability: transform.capability, name: transform.name});
    const id = key(transform.capability, transform.name);
    bindings.set(id, [...(bindings.get(id) ?? []), binding]);
  }
  return Object.freeze({
    select(capability: string, name: string): ModelTransformBinding | null {
      if (!complete) throw new ModelTransformError('plugin_model_transform_unavailable', '插件模型变换的启动选择尚未完整确认。', {capability, name});
      const selected = bindings.get(key(capability, name)) ?? [];
      if (selected.length > 1) throw new ModelTransformError('plugin_model_transform_ambiguous', '同一模型变换有多个插件提供方。', {capability, name});
      return selected[0] ?? null;
    },
    run(binding: ModelTransformBinding, phase: ModelTransformPhase, payload: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
      const selected = bindings.get(key(binding.capability, binding.name));
      if (!complete || selected?.length !== 1 || selected[0] !== binding)
        return Promise.reject(new ModelTransformError('plugin_model_transform_unavailable', '模型变换不属于本次固定提供方。', {name: binding.name}));
      return run({packageKey: binding.packageKey, capability: binding.capability, name: binding.name, phase, payload,
        ...(signal === undefined ? {} : {signal})});
    },
  });
}
