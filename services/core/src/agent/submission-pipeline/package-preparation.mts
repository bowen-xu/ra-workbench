import { createHash } from 'node:crypto';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ReceiptIdentity, SqlFailureKind } from '../../data-interface/sql-immediate/types.mts';
import { PluginDataError, PluginDeclaredError } from '../../plugin-data/errors.mts';

/** Computes the canonical SHA-256 `ReceiptIdentity` for an idempotent submission preparation operation. */
export function computePreparationReceiptIdentity(options: {
  readonly operationId: string;
  readonly family: string;
  readonly version: number;
  readonly payload: JsonValue;
}): ReceiptIdentity {
  const bytes = encodeCanonicalJsonValue(options.payload);
  return {
    operationId: options.operationId,
    kind: options.family,
    version: options.version,
    fingerprint: createHash('sha256')
      .update(`${options.family}:${options.version}:`)
      .update(bytes)
      .digest(),
  };
}

export type ClassifiedPluginPreparationFailure =
  | { readonly kind: 'unbound' }
  | { readonly kind: 'invalid_input' }
  | {
      readonly kind: 'declared_storage';
      readonly sqlKind: Extract<SqlFailureKind, 'Corrupt' | 'Conflict' | 'Invalid' | 'Unavailable'>;
      readonly declaredCode: string;
      readonly epoch?: string;
      readonly sqlFence?: string;
      readonly phase?: string;
      readonly safeCause?: string;
      readonly sqliteCode?: string;
      readonly sqliteExtendedCode?: number;
    }
  | { readonly kind: 'declared_other'; readonly declaredCode: string }
  | { readonly kind: 'machinery'; readonly outcomeUnknown: boolean };

const STORAGE_CODES = new Set(['invalid', 'conflict', 'corrupt', 'unavailable']);

/** Normalizes failures thrown by a plugin-backed submission preparation or lookup into a structured classification shared across Workspace and PluginKind pipelines. */
export function classifyPluginPreparationFailure(cause: unknown): ClassifiedPluginPreparationFailure {
  if (cause instanceof PluginDeclaredError) {
    if (cause.code === 'unbound') {
      return { kind: 'unbound' };
    }
    if (cause.code === 'invalid_input') {
      return { kind: 'invalid_input' };
    }
    if (STORAGE_CODES.has(cause.code)) {
      const details = isJsonObject(cause.details) ? cause.details : {};
      const readText = (field: string): string | undefined =>
        typeof details[field] === 'string' ? (details[field] as string) : undefined;
      const readInt = (field: string): number | undefined =>
        typeof details[field] === 'number' && Number.isInteger(details[field])
          ? (details[field] as number)
          : undefined;
      const sqlKind =
        cause.code === 'corrupt'
          ? 'Corrupt'
          : cause.code === 'conflict'
            ? 'Conflict'
            : cause.code === 'invalid'
              ? 'Invalid'
              : 'Unavailable';
      const epoch = readText('epoch');
      const sqlFence = readText('sqlFence');
      const phase = readText('phase');
      const safeCause = readText('safeCause');
      const sqliteCode = readText('sqliteCode');
      const sqliteExtendedCode = readInt('sqliteExtendedCode');
      return {
        kind: 'declared_storage',
        sqlKind,
        declaredCode: cause.code,
        ...(epoch !== undefined ? { epoch } : {}),
        ...(sqlFence !== undefined ? { sqlFence } : {}),
        ...(phase !== undefined ? { phase } : {}),
        ...(safeCause !== undefined ? { safeCause } : {}),
        ...(sqliteCode !== undefined ? { sqliteCode } : {}),
        ...(sqliteExtendedCode !== undefined ? { sqliteExtendedCode } : {}),
      };
    }
    return { kind: 'declared_other', declaredCode: cause.code };
  }
  const outcomeUnknown = !(cause instanceof PluginDataError) || cause.outcome === 'unknown';
  return { kind: 'machinery', outcomeUnknown };
}
