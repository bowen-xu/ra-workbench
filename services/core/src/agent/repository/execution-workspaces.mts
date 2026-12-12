import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original repository/execution_workspaces.rs, c54f796: app-owned frozen-copy binding, caller owns commit.
import { createHash } from 'node:crypto';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { WorkspaceManifestSerde, validateManifest, type WorkspaceManifest } from '@research-assistant/agent-core/workspace';
import { ownedValueEqual, utf8Length } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import * as submissions from './submissions.mts';
import * as discard from './execution-workspaces/discard.mts';
import * as generation from './execution-workspaces/generation.mts';
import { resource } from '../context-session/resource-grants.mts';
import { isDirectoryGroup, isGroupResource } from '../context-session/sources/contracts.mts';

export { discard, generation };
export * as history from './execution-workspaces/history.mts';

export class WorkspaceError extends Error {
  constructor(readonly code: 'Conflict' | 'Denied' | 'Storage') {
    super({
      Conflict: 'execution workspace identity changed',
      Denied: 'execution workspace is not authorized',
      Storage: 'execution workspace store unavailable',
    }[code]);
  }
}
/** That the package providing the conversation's kind confirmed the session's scope over the resource, taken before the caller's connection (`../workspace-scope.mts`). A transaction is given it and checks Core's own records, and that the answer was about this binding's resource; the resource's own state is the package's and is not looked up here. */
export interface ConfirmedWorkspace {
  readonly resource: string;
}

export interface Binding {
  readonly conversation_id: string;
  readonly request_id: string;
  readonly turn_id: string;
  readonly context_snapshot_id: string;
  readonly resource_id: string;
  readonly lease_id: string;
  readonly manifest_hash: string;
}
export const hash = (json: string): string => createHash('sha256').update(json).digest('hex');

export function encoded(manifest: WorkspaceManifest): readonly [string, string] {
  try {
    validateManifest(manifest);
    const copy = {
      ...manifest,
      files: [...manifest.files].sort((a, b) => Buffer.compare(Buffer.from(a.file.path), Buffer.from(b.file.path))),
    };
    const json = new TextDecoder().decode(WorkspaceManifestSerde.encode(copy));
    if (utf8Length(json) > 32n * 1024n * 1024n)
      throw new Error();
    return [hash(json), json];
  } catch {
    throw new WorkspaceError('Conflict');
  }
}

export async function storage<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof WorkspaceError ? cause : new WorkspaceError('Storage');
  }
}
/** That the confirmed scope is about this binding: it names the binding's resource. */
export function owns(scope: ConfirmedWorkspace, b: Binding): void {
  if (scope.resource !== b.resource_id)
    throw new WorkspaceError('Denied');
}

export async function visible(db: Connection, b: Binding, scope: ConfirmedWorkspace): Promise<void> {
  owns(scope, b);
  await storage(async () => {
    if (!(await db.get("select exists(select 1 from agent_submissions s join agent_conversations c on c.id=s.conversation_id join agent_conversation_bindings b on b.conversation_id=c.id where s.conversation_id=?1 and s.request_id=?2 and s.turn_id=?3 and s.context_snapshot_id=?4 and b.resource_kind not in ('note','readingNote') and b.resource_id=?5 and c.archived=0) as allowed", [b.conversation_id, b.request_id, b.turn_id, b.context_snapshot_id, b.resource_id]))?.allowed) {
      throw new WorkspaceError('Denied');
    }
  });
}
const object = (value: JsonValue | undefined): {
  [key: string]: JsonValue;
} | null => value !== undefined && isJsonObject(value) ? value : null;

export async function prepareIn(db: Connection, requestId: string, resourceId: string, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<Binding> {
  await discard.ensurePreparationAllowed(db, manifest.identity.conversation_id, requestId);
  let record;
  try {
    record = await submissions.read(db, manifest.identity.conversation_id, requestId);
  } catch {
    throw new WorkspaceError('Storage');
  }
  if (record === null || record.turn_id !== manifest.identity.turn_id) {
    throw new WorkspaceError('Conflict');
  }
  const [manifest_hash, json] = encoded(manifest);
  const binding: Binding = {
    conversation_id: record.conversation_id,
    request_id: requestId,
    turn_id: record.turn_id,
    context_snapshot_id: record.context_snapshot_id,
    resource_id: resourceId,
    lease_id: manifest.identity.lease_id,
    manifest_hash,
  };
  await eligible(db, binding, scope);
  for (const source of record.input.context) {
    if (source.kind === 'note' || source.kind === 'readingNote') {
      throw new WorkspaceError('Conflict');
    }
    let anchor;
    try {
      if (source.anchor === null)
        throw new Error();
      anchor = object(decodeJsonValue(Buffer.from(source.anchor)));
      if (anchor === null)
        throw new Error();
    } catch {
      throw new WorkspaceError('Conflict');
    }
    const grant = resource(source), owner = object(anchor.contextOwner);
    const anchorWorkspaceId = anchor.workspaceId;
    if (grant !== null && isGroupResource(grant) && isDirectoryGroup(grant) && grant.newMemberAccess !== null && grant.resourceId === resourceId && source.resourceId === resourceId && anchorWorkspaceId === resourceId && typeof owner?.kind === 'string' && owner.kind === grant.kind && owner.resourceId === resourceId && ownedValueEqual(anchor.contextScope, anchor.resource) && anchor.supplementalContext === false) {
      continue;
    }
    const file = manifest.files.find(file => file.file.path === source.resourceId);
    if (file === undefined || source.revision !== `sha256:${file.file.version.sha256}` || anchorWorkspaceId !== resourceId || typeof anchor.diskSha256 !== 'string' || `sha256:${anchor.diskSha256}` !== file.source.revision || (typeof anchor.bufferRevision === 'string' ? anchor.bufferRevision : null) !== (file.source.editor?.revision ?? null)) {
      throw new WorkspaceError('Conflict');
    }
  }
  if (manifest.files.some(file => file.source.resource_id !== `${resourceId}/${file.file.path}`)) {
    throw new WorkspaceError('Conflict');
  }
  return storage(async () => {
    const previous = await db.get('select lease_id,manifest_hash,resource_id from agent_execution_workspaces where conversation_id=?1 and request_id=?2', [binding.conversation_id, requestId]);
    if (previous !== undefined) {
      if (previous.lease_id !== binding.lease_id || previous.manifest_hash !== manifest_hash || previous.resource_id !== resourceId) {
        throw new WorkspaceError('Conflict');
      }
      return binding;
    }
    await db.run('insert into agent_execution_workspaces(conversation_id,request_id,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json) values(?1,?2,?3,?4,?5,?6,?7,?8)', [
      binding.conversation_id,
      requestId,
      binding.turn_id,
      binding.context_snapshot_id,
      resourceId,
      binding.lease_id,
      manifest_hash,
      json,
    ]);
    return binding;
  });
}
export const bindingParams = (b: Binding) => [
  b.conversation_id,
  b.request_id,
  b.turn_id,
  b.context_snapshot_id,
  b.resource_id,
  b.lease_id,
  b.manifest_hash,
];

export async function state(db: Connection, b: Binding, scope: ConfirmedWorkspace): Promise<string> {
  await eligible(db, b, scope);
  return storage(async () => {
    const row = await db.get('select state,manifest_json from agent_execution_workspaces where conversation_id=?1 and request_id=?2 and turn_id=?3 and context_snapshot_id=?4 and resource_id=?5 and lease_id=?6 and manifest_hash=?7', bindingParams(b));
    if (row === undefined || hash(String(row.manifest_json)) !== b.manifest_hash) {
      throw new WorkspaceError('Conflict');
    }
    return String(row.state);
  });
}

async function readMetadata(db: Connection, conversation: string, request: string, scope: ConfirmedWorkspace): Promise<readonly [Binding, WorkspaceManifest] | null> {
  await discard.ensurePreparationAllowed(db, conversation, request);
  const saved = await readMetadataUnscoped(db, conversation, request);
  if (saved !== null)
    await visible(db, saved[0], scope);
  return saved;
}

export async function readMetadataUnscoped(db: Connection, conversation: string, request: string): Promise<readonly [Binding, WorkspaceManifest] | null> {
  return storage(async () => {
    const row = await db.get('select turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json from agent_execution_workspaces where conversation_id=?1 and request_id=?2', [conversation, request]);
    if (row === undefined)
      return null;
    let binding: Binding;
    let manifest: WorkspaceManifest;
    try {
      binding = {
        conversation_id: conversation,
        request_id: request,
        turn_id: stringifyUuid(parseUuid(String(row.turn_id))),
        context_snapshot_id: stringifyUuid(parseUuid(String(row.context_snapshot_id))),
        resource_id: stringifyUuid(parseUuid(String(row.resource_id))),
        lease_id: stringifyUuid(parseUuid(String(row.lease_id))),
        manifest_hash: String(row.manifest_hash),
      };
      const json = String(row.manifest_json);
      if (utf8Length(json) > 32n * 1024n * 1024n)
        throw new Error();
      manifest = WorkspaceManifestSerde.decode(Buffer.from(json));
    } catch {
      throw new WorkspaceError('Conflict');
    }
    if (encoded(manifest)[0] !== binding.manifest_hash || manifest.identity.conversation_id !== conversation || manifest.identity.turn_id !== binding.turn_id || manifest.identity.lease_id !== binding.lease_id) {
      throw new WorkspaceError('Conflict');
    }
    return [binding, manifest];
  });
}

export async function read(db: Connection, conversation: string, request: string, scope: ConfirmedWorkspace) {
  const saved = await readMetadata(db, conversation, request, scope);
  if (saved !== null && await state(db, saved[0], scope) === 'revoked') {
    throw new WorkspaceError('Denied');
  }
  return saved;
}

export function readForReview(db: Connection, conversation: string, request: string, scope: ConfirmedWorkspace) {
  return readMetadata(db, conversation, request, scope);
}

export async function readBindingForReview(db: Connection, binding: Binding, scope: ConfirmedWorkspace): Promise<WorkspaceManifest> {
  const original = await readForReview(db, binding.conversation_id, binding.request_id, scope);
  if (original !== null) {
    if (ownedValueEqual(original[0], binding))
      return original[1];
    if (original[0].lease_id === binding.lease_id)
      throw new WorkspaceError('Conflict');
  }
  return generation.readForReview(db, binding, scope);
}

export async function approveIn(db: Connection, binding: Binding, scope: ConfirmedWorkspace): Promise<void> {
  if (await state(db, binding, scope) === 'revoked')
    throw new WorkspaceError('Denied');
  await storage(() => db.run("update agent_execution_workspaces set state='approved' where conversation_id=?1 and request_id=?2", [binding.conversation_id, binding.request_id]));
}

export async function revokeIn(db: Connection, conversation: string, request: string): Promise<void> {
  await storage(() => db.run("update agent_execution_workspaces set state='revoked' where conversation_id=?1 and request_id=?2", [conversation, request]));
}

export async function revokeBindingIn(db: Connection, b: Binding): Promise<void> {
  const result = await storage(() => db.run("update agent_execution_workspaces set state='revoked' where conversation_id=?1 and request_id=?2 and turn_id=?3 and context_snapshot_id=?4 and resource_id=?5 and lease_id=?6 and manifest_hash=?7", bindingParams(b)));
  if (BigInt(result.changes) !== 1n)
    throw new WorkspaceError('Conflict');
}

export async function authorize(db: Connection, binding: Binding, manifest: WorkspaceManifest, scope: ConfirmedWorkspace): Promise<void> {
  if (manifest.identity.conversation_id !== binding.conversation_id || manifest.identity.turn_id !== binding.turn_id || manifest.identity.lease_id !== binding.lease_id || encoded(manifest)[0] !== binding.manifest_hash) {
    throw new WorkspaceError('Conflict');
  }
  if (await state(db, binding, scope) !== 'approved') {
    throw new WorkspaceError('Denied');
  }
}

export async function eligible(db: Connection, b: Binding, scope: ConfirmedWorkspace): Promise<void> {
  await visible(db, b, scope);
  const finished = await (async () => {
    try {
      return (await db.get("select exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='turnFinished' and json_extract(payload_json,'$.payload.turnId')=?2) as finished", [b.conversation_id, b.turn_id]))?.finished;
    } catch {
      throw new WorkspaceError('Storage');
    }
  })();
  if (finished)
    throw new WorkspaceError('Denied');
}

export async function latestPreparedScopeIn(db: Connection, conversationId: string, resourceId: string): Promise<readonly [string, string] | null> {
  const row = await storage(() => db.get("select request_id,context_snapshot_id from agent_execution_workspaces where conversation_id=?1 and resource_id=?2 and state in ('prepared','approved') order by rowid desc limit 1", [conversationId, resourceId]));
  if (row === undefined)
    return null;
  return [stringifyUuid(parseUuid(String(row.request_id))), stringifyUuid(parseUuid(String(row.context_snapshot_id)))];
}
