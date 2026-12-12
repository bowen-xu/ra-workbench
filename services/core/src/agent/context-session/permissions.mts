// Original context_session/permissions.rs: selected child grants are a tool ceiling, never filesystem/shell grants.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { isDirectoryGroup, ResourceSerde, type Resource } from './sources/contracts.mts';

const anchor = (text: string | null): Readonly<Record<string, JsonValue>> | null => {
  try {
    if (text === null)
      return null;
    const value = decodeJsonValue(Buffer.from(text));
    return isJsonObject(value) ? value : null;
  } catch {
    return null;
  }
};
const object = (value: JsonValue | undefined): Readonly<Record<string, JsonValue>> | null => value !== undefined && isJsonObject(value) ? value : null;
const workspaceIdOf = (a: Readonly<Record<string, JsonValue>> | null): string | null => typeof a?.workspaceId === 'string' ? a.workspaceId : null;
const isWorkspaceOwner = (owner: Readonly<Record<string, JsonValue>> | null): boolean => typeof owner?.kind === 'string' && owner.kind !== 'note' && !owner.kind.endsWith('Group');

export function workspaceScope(record: SubmissionRecord): Resource | null {
  for (const source of record.input.context) {
    const a = anchor(source.anchor);
    const owner = object(a?.contextOwner);
    if (!a || a.supplementalContext === true || !isWorkspaceOwner(owner))
      continue;
    let scope;
    try {
      scope = ResourceSerde.decode(encodeJsonValue(a.contextScope ?? null));
    } catch {
      continue;
    }
    if (isDirectoryGroup(scope) && workspaceIdOf(a) === scope.resourceId && owner?.resourceId === scope.resourceId) {
      return scope;
    }
  }
  return null;
}

export function workspacePaths(record: SubmissionRecord): Set<string> | null {
  let primary: string | null = null;
  for (const source of record.input.context) {
    const a = anchor(source.anchor);
    const id = workspaceIdOf(a);
    if (a?.supplementalContext !== true && id !== null) {
      primary = id;
      break;
    }
  }
  if (primary === null)
    return null;
  let configured = false;
  const writable = new Set<string>();
  for (const source of record.input.context) {
    const a = anchor(source.anchor);
    const owner = object(a?.contextOwner);
    if (a !== null && isWorkspaceOwner(owner) && owner?.resourceId === primary) {
      configured = true;
      const res = object(a.resource);
      if (a.contextAccess === 'readWrite' && (!res || 'path' in res)) {
        writable.add(source.resourceId);
      }
    }
  }
  return configured ? writable : null;
}

export function selectedWorkspacePaths(record: SubmissionRecord): Set<string> | null {
  if (workspacePaths(record) === null)
    return null;
  return new Set(record.input.context.filter(source => {
    const a = anchor(source.anchor);
    const owner = object(a?.contextOwner);
    const res = object(a?.resource);
    return a !== null && isWorkspaceOwner(owner) && a.supplementalContext !== true && (!res || 'path' in res);
  }).map(source => source.resourceId));
}
