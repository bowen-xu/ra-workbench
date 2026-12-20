import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { SubagentRole } from './types.mts';

export interface SubagentContextRestriction {
  readonly maxAccess: 'readOnly' | null;
  readonly excludedResourceKeys?: readonly string[];
  readonly allowedResourceKeys?: readonly string[] | null;
  readonly readOnlyResourceKeys?: readonly string[];
}

export function defaultContextRestrictionForRole(agentType: SubagentRole): SubagentContextRestriction {
  return agentType === 'explorer' ? { maxAccess: 'readOnly' } : { maxAccess: null };
}

export function serializeContextRestriction(restriction: SubagentContextRestriction): string {
  const payload: Record<string, JsonValue> = {
    maxAccess: restriction.maxAccess,
  };
  if (restriction.excludedResourceKeys !== undefined && restriction.excludedResourceKeys.length > 0) {
    payload.excludedResourceKeys = [...restriction.excludedResourceKeys];
  }
  if (restriction.allowedResourceKeys !== undefined && restriction.allowedResourceKeys !== null) {
    payload.allowedResourceKeys = [...restriction.allowedResourceKeys];
  }
  if (restriction.readOnlyResourceKeys !== undefined && restriction.readOnlyResourceKeys.length > 0) {
    payload.readOnlyResourceKeys = [...restriction.readOnlyResourceKeys];
  }
  return Buffer.from(encodeCanonicalJsonValue(payload)).toString('utf8');
}

export function parseContextRestriction(
  rawJson: string | null | undefined,
  agentType: SubagentRole,
): SubagentContextRestriction {
  if (rawJson === null || rawJson === undefined || rawJson.trim() === '') {
    return defaultContextRestrictionForRole(agentType);
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultContextRestrictionForRole(agentType);
    }
    const obj = parsed as Record<string, unknown>;
    const maxAccess: 'readOnly' | null =
      agentType === 'explorer' || obj.maxAccess === 'readOnly' ? 'readOnly' : null;
    const stringArray = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : undefined;
    const excludedResourceKeys = stringArray(obj.excludedResourceKeys);
    const allowedResourceKeys =
      obj.allowedResourceKeys === null ? null : stringArray(obj.allowedResourceKeys);
    const readOnlyResourceKeys = stringArray(obj.readOnlyResourceKeys);
    return {
      maxAccess,
      ...(excludedResourceKeys !== undefined ? { excludedResourceKeys } : {}),
      ...(allowedResourceKeys !== undefined ? { allowedResourceKeys } : {}),
      ...(readOnlyResourceKeys !== undefined ? { readOnlyResourceKeys } : {}),
    };
  } catch {
    return defaultContextRestrictionForRole(agentType);
  }
}

export function resourceKeyOf(resource: JsonValue | undefined): string | null {
  if (!isJsonObject(resource)) {
    return null;
  }
  const kind = resource.kind;
  const resourceId = resource.resourceId;
  if (typeof kind !== 'string' || typeof resourceId !== 'string' || kind === '' || resourceId === '') {
    return null;
  }
  return `${kind}:${resourceId}`;
}

function downgradeResourceReadOnly(resource: JsonValue): JsonValue {
  if (!isJsonObject(resource)) {
    return resource;
  }
  const next: Record<string, JsonValue> = { ...resource };
  if ('access' in next && next.access !== null) {
    next.access = 'readOnly';
  }
  if ('newMemberAccess' in next && next.newMemberAccess !== null) {
    next.newMemberAccess = 'readOnly';
  }
  if ('groupAccess' in next && next.groupAccess !== null) {
    next.groupAccess = 'readOnly';
  }
  if (Array.isArray(next.parts)) {
    next.parts = next.parts.map(part => {
      if (!isJsonObject(part)) {
        return part;
      }
      const nextPart: Record<string, JsonValue> = { ...part };
      if ('access' in nextPart && nextPart.access !== null) {
        nextPart.access = 'readOnly';
      }
      if ('resource' in nextPart) {
        nextPart.resource = downgradeResourceReadOnly(nextPart.resource ?? null);
      }
      return nextPart;
    });
  }
  return next;
}

/**
 * Pure monotonic narrowing function: strictly restricts a parent context
 * configuration state without ever adding resources or widening `readOnly` to
 * `readWrite`.
 */
export function applyContextRestriction(
  state: JsonValue,
  restriction: SubagentContextRestriction,
): JsonValue {
  if (!isJsonObject(state)) {
    return state;
  }
  const allowedSet =
    restriction.allowedResourceKeys !== undefined && restriction.allowedResourceKeys !== null
      ? new Set(restriction.allowedResourceKeys)
      : null;
  const excludedSet =
    restriction.excludedResourceKeys !== undefined && restriction.excludedResourceKeys.length > 0
      ? new Set(restriction.excludedResourceKeys)
      : null;
  const readOnlySet =
    restriction.readOnlyResourceKeys !== undefined && restriction.readOnlyResourceKeys.length > 0
      ? new Set(restriction.readOnlyResourceKeys)
      : null;
  const forceAllReadOnly = restriction.maxAccess === 'readOnly';

  const filterList = (list: JsonValue | undefined): JsonValue => {
    if (!Array.isArray(list)) {
      return list ?? [];
    }
    const result: JsonValue[] = [];
    for (const entry of list) {
      if (!isJsonObject(entry)) {
        continue;
      }
      const key = resourceKeyOf(entry.resource);
      if (allowedSet !== null && (key === null || !allowedSet.has(key))) {
        continue;
      }
      if (excludedSet !== null && key !== null && excludedSet.has(key)) {
        continue;
      }
      const shouldReadOnly = forceAllReadOnly || (readOnlySet !== null && key !== null && readOnlySet.has(key));
      if (shouldReadOnly) {
        result.push({
          ...entry,
          resource: downgradeResourceReadOnly(entry.resource ?? null),
        });
      } else {
        result.push(structuredClone(entry));
      }
    }
    return result;
  };

  return {
    ...state,
    persistent: filterList(state.persistent),
    temporary: filterList(state.temporary),
  };
}
