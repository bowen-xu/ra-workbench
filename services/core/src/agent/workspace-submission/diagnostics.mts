import { NativeHostErrorSerde } from '../../runtime-plugins/native/diagnostics.mts';
import { PluginDataErrorSerde } from '../../data-interface/plugin-resources.wire.mts';
import { SafeDatabaseErrorSerde } from '../../runtime-plugins/native/safe-database-error.wire.mts';
// Original safe source provenance augments the existing code/reason classification.
import type { FailureCause } from '../../ai/structured-resource-validation/flow.mts';
import type { WorkspaceContextError } from '../workspace-context.mts';
import type { WorkspaceNativeError } from '../workspace-submission.mts';
import type { PluginDataError } from '../../data-interface/plugin-resources.mts';
import type { SafeDatabaseError } from '../../runtime-plugins/native/safe-database-error.mts';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde, writeShape, type Serde } from '@research-assistant/workbench-backend-sdk/serde';
import { isJsonObject } from '@research-assistant/agent-core/primitives';

export type WorkspaceSourceDiagnostic = {
  kind: 'native';
  packageKey: string;
  instanceId: string;
  requestId: string;
  rejection: WorkspaceContextError | null;
} | {
  kind: 'nativeFailure';
  error: WorkspaceNativeError;
} | {
  kind: 'data';
  error: PluginDataError;
} | {
  kind: 'database';
  error: SafeDatabaseError;
} | {
  kind: 'unavailable';
};

export function sourceDiagnostic(cause: FailureCause, rejection: WorkspaceContextError | null): WorkspaceSourceDiagnostic | null {
  switch (cause.kind) {
    case 'nativeRejection': return {
      kind: 'native',
      packageKey: cause.origin.packageKey,
      instanceId: cause.origin.instanceId,
      requestId: cause.origin.nativeRequestId,
      rejection,
    };
    case 'sourceData': return { kind: 'data', error: cause.error };
    case 'sourceDatabase': return { kind: 'database', error: cause.error };
    case 'sourceReadUnavailable': return { kind: 'unavailable' };
    case 'original': return null;
  }
}

export interface WorkspacePreparationDiagnostic {
  conversationId: string;
  resourceId: string;
  operationId: string;
  inputId: string;
  source: WorkspaceSourceDiagnostic;
}
// Concrete error DTOs supply their existing public Serde; generic Error fields are never stringified as an empty object.
export class WorkspaceFailure<E> {
  readonly workspaceSource: WorkspacePreparationDiagnostic;
  constructor(readonly error: E, source: WorkspaceSourceDiagnostic, conversationId: string, resourceId: string, operationId: string, inputId: string) {
    this.workspaceSource = {
      conversationId,
      resourceId,
      operationId,
      inputId,
      source,
    };
  }
  toValue(errorSerde: Serde<E>, sourceSerde: Serde<WorkspacePreparationDiagnostic>): JsonValue {
    const value = decodeJsonValue(errorSerde.encode(this.error));
    if (!isJsonObject(value)) {
      throw new Error('queued preparation errors are objects');
    }
    return {
      ...value,
      workspaceSource: decodeJsonValue(sourceSerde.encode(this.workspaceSource)),
    };
  }
}
// Original WorkspaceSourceDiagnostic and WorkspacePreparationDiagnostic derive Serialize only.
export function sourceValue(value: WorkspaceSourceDiagnostic | null): JsonValue {
  if (value === null)
    return null;
  switch (value.kind) {
    case 'native': return {
      kind: value.kind,
      packageKey: value.packageKey,
      instanceId: value.instanceId,
      requestId: value.requestId,
      ...(value.rejection === null ? {} : { rejection: value.rejection }),
    };
    case 'nativeFailure': return { kind: value.kind, error: value.error.toJSON() };
    case 'data': return { kind: value.kind, error: value.error.toJSON() };
    case 'database': return { kind: value.kind, error: value.error.toJSON() };
    case 'unavailable': return { kind: value.kind };
  }
}
export const WorkspaceSourceDiagnosticSerde = defineSerde<WorkspaceSourceDiagnostic>({
  kind: 'custom',
  read() {
    throw new Error('writing source diagnostic is serialize-only');
  },
  write(value) {
    const source = value as WorkspaceSourceDiagnostic;
    switch (source.kind) {
      case 'nativeFailure': return {
        kind: source.kind,
        error: writeShape(NativeHostErrorSerde.shape, source.error.original),
      };
      case 'data': return { kind: source.kind, error: writeShape(PluginDataErrorSerde.shape, source.error) };
      case 'database': return { kind: source.kind, error: writeShape(SafeDatabaseErrorSerde.shape, source.error) };
      default: return sourceValue(source);
    }
  },
});
const preparationWire = defineSerde<WorkspacePreparationDiagnostic>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    operationId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    source: { shape: WorkspaceSourceDiagnosticSerde.shape },
  },
});
export const WorkspacePreparationDiagnosticSerde = defineSerde<WorkspacePreparationDiagnostic>({
  kind: 'custom',
  read() {
    throw new Error('writing preparation diagnostic is serialize-only');
  },
  write(value) {
    return decodeJsonValue(preparationWire.encode(value as WorkspacePreparationDiagnostic));
  },
});
