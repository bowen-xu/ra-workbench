import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original agent/resource_catalog.rs, c54f796. Host-bound identities never grant renderer file access.
import { createHash } from 'node:crypto';
import { stat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSerde, readShape } from '@research-assistant/workbench-backend-sdk/serde';
import { toI64 } from '@research-assistant/workbench-backend-sdk/integers';
import type { BindingKind } from '@research-assistant/agent-core/conversation';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { isNilUuid, rustTrim } from '@research-assistant/agent-core/primitives';
import type { ContextText } from '@research-assistant/agent-core/submission';
import { UserInputSerde, type UserInput } from '@research-assistant/agent-core/user-input';
import { object } from '@research-assistant/agent-core/text-patch/address';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import * as noteContext from '../notes/agent-context.mts';
import * as readingNoteContext from '../notes/linked-agent-context.mts';
import { findNoteOwnersKind, observeLinkedNoteRecord, type ObservedReadingRecord } from '../notes/linked-source-questions.mts';
import { NativeHostError } from '../runtime-plugins/native/diagnostics.mts';
import { bindingTargetSql } from './repository/catalog.mts';
import { confirmBindingTarget, SessionKindFailure } from './session-kinds.mts';
import { discoverUnder } from './skills/discovery.mts';
import { isTrusted, confirmed as confirmedTrust } from './repository/instruction-trust.mts';
import { InstructionReadError } from './instructions.mts';
import type { WorkspaceResourceFile } from './workspace-resources.mts';
import { commandWorker } from './resource-command-worker.mts';

export interface Request {
  conversationId: string;
  kind: string;
  resourceId: string;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    kind: { shape: { kind: 'string' } },
    resourceId: { shape: { kind: 'string' } },
  },
});

export interface Resource {
  group: string;
  label: string;
  source: string;
  input: UserInput;
}
export const ResourceSerde = defineSerde<Resource>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    group: { shape: { kind: 'string' } },
    label: { shape: { kind: 'string' } },
    source: { shape: { kind: 'string' } },
    input: { shape: UserInputSerde.shape },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'Invalid' | 'Unbound' | 'Unavailable' | 'Native', readonly original: NativeHostError | null = null) {
    super(kind);
    this.name = 'ResourceCatalogError';
  }
  toJSON(): JsonValue {
    return this.kind === 'Native' ? this.original!.toJSON() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('resource catalog error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});
export type CatalogRead<T> = {
  kind: 'Ready';
  value: T;
} | {
  kind: 'Need';
  input: unknown;
};
const uuid = defineSerde<string>({ kind: 'uuid' });
const parseUuid = (value: string): string => readShape(uuid.shape, value) as string;
export const agentListHostResources = (store: AppStore, request: Request): Promise<Resource[]> => listCurrent(store, request);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const HOST_KIND_TOKEN = /^[a-z][a-zA-Z0-9_-]{0,63}$/u;

export async function listCurrent(store: AppStore, request: Request): Promise<Resource[]> {
  return commandWorker(() => list(store, request), () => new Error('Unavailable'));
}

function hostKind(store: AppStore, value: string): value is BindingKind {
  return value === 'note' || value === 'readingNote'
    || store.sessionKinds()?.provider(value) != null
    || store.contextSourceProviders()?.provider(value) != null
    || HOST_KIND_TOKEN.test(value);
}

function validateRequest(store: AppStore, request: Request): void {
  if (isNilUuid(request.conversationId) || rustTrim(request.resourceId) === '' || Buffer.byteLength(request.resourceId) > 1024 || !hostKind(store, request.kind)) {
    throw new Error('Invalid');
  }
}

async function scalarInteger(db: Connection, sql: string, params: readonly string[]): Promise<bigint> {
  const row = await db.get(sql, [...params]);
  if (row === undefined)
    throw new globalThis.Error('QueryReturnedNoRows');
  const value = Object.values(row)[0];
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new globalThis.Error('InvalidSqlInteger');
  }
  return toI64(value);
}

async function validateScope(store: AppStore, db: Connection, request: Request, targetConfirmed: boolean): Promise<void> {
  let bound: boolean;
  try {
    bound = await scalarInteger(db, 'select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind=?2 and b.resource_id=?3 and c.archived=0)', [request.conversationId, request.kind, request.resourceId]) !== 0n;
  } catch {
    throw new Error('Unavailable');
  }
  if (bound)
    return;
  let exists: boolean;
  try {
    exists = await scalarInteger(db, 'select exists(select 1 from agent_conversations where id=?1)', [request.conversationId]) !== 0n;
  } catch {
    throw new Error('Unavailable');
  }
  if (exists)
    throw new Error('Unbound');
  if (!hostKind(store, request.kind))
    throw new Error('Invalid');
  // A kind a package provides is the package's answer, given before Core took its connection.
  const target = bindingTargetSql(request.kind, targetConfirmed);
  try {
    exists = target === undefined ? targetConfirmed : target === null ? true : await scalarInteger(db, target, [request.resourceId]) !== 0n;
  } catch {
    throw new Error('Unavailable');
  }
  if (!exists)
    throw new Error('Unbound');
}
/** A kind a package provides is the package's answer, asked before Core takes its connection; a resource it does not have is unbound. */
/** A request over the resource kind a package provides. */
const ofResourceKind = (store: AppStore, request: Request): boolean => {
  const provider = store.contextSourceProviders()?.provider(request.kind);
  if (provider != null)
    return provider.directory !== undefined;
  return request.kind === 'workspace' || store.sessionKinds()?.provider(request.kind)?.workspaceBuild !== undefined;
};

async function confirmedTarget(store: AppStore, request: Request): Promise<boolean> {
  try {
    return await confirmBindingTarget(store.sessionKinds(), request, store.contextSourceProviders());
  } catch (cause) {
    if (!(cause instanceof SessionKindFailure))
      throw cause;
    throw new Error(cause.kind === 'unbound' ? 'Unbound' : 'Unavailable');
  }
}

export async function authorize(store: AppStore, request: Request): Promise<void> {
  validateRequest(store, request);
  const targetConfirmed = await confirmedTarget(store, request);
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Unavailable');
  }
  try {
    await validateScope(store, guard.raw, request, targetConfirmed);
    if (ofResourceKind(store, request)) {
      try {
        parseUuid(request.resourceId);
      } catch {
        throw new Error('Invalid');
      }
    }
  } finally {
    await guard.close();
  }
}

export async function list(store: AppStore, request: Request): Promise<Resource[]> {
  const providers = store.contextSourceProviders();
  const provider = providers?.provider(request.kind);
  const fallbackFiles = store.workspaceResourceSource();
  if (ofResourceKind(store, request) && fallbackFiles === null && providers !== null && provider != null && provider.inventory !== undefined) {
    await authorize(store, request);
    let observedFiles: readonly WorkspaceResourceFile[];
    try {
      const answer = await providers.question(request.kind, 'inventory', {
        question: 'inventory',
        kind: request.kind,
        resourceId: request.resourceId,
        hostFiles: true,
      });
      if (!isRecord(answer) || !Array.isArray(answer.files)) {
        throw new Error('Unavailable');
      }
      observedFiles = answer.files.map(entry => {
        if (!isRecord(entry) || typeof entry.relativePath !== 'string' || typeof entry.kind !== 'string' || typeof entry.sha256 !== 'string') {
          throw new Error('Unavailable');
        }
        return {
          relativePath: entry.relativePath,
          kind: entry.kind,
          sha256: entry.sha256,
        };
      });
    } catch (cause) {
      if (cause instanceof Error)
        throw cause;
      throw new Error('Unavailable');
    }
    const read = await listWithFiles(store, request, async () => ({ kind: 'Ready', value: observedFiles }));
    if (read.kind === 'Need')
      throw new Error('Unavailable');
    return read.value;
  }
  let observedContexts: readonly ContextText[] | null = null;
  if (!ofResourceKind(store, request) && request.kind !== 'note' && request.kind !== 'readingNote'
    && providers !== null && provider != null && provider.descriptor !== undefined) {
    const hasFallbackSource = false;
    if (!hasFallbackSource) {
      await authorize(store, request);
      try {
        const answer = await providers.question(request.kind, 'descriptor', {
          question: 'descriptor',
          kind: request.kind,
          resourceId: request.resourceId,
          hostResources: true,
        });
        if (!isRecord(answer) || !Array.isArray(answer.contexts)) {
          throw new Error('Unavailable');
        }
        observedContexts = answer.contexts.map(entry => {
          if (!isRecord(entry) || typeof entry.sourceId !== 'string' || typeof entry.kind !== 'string'
            || typeof entry.resourceId !== 'string' || typeof entry.revision !== 'string' || typeof entry.text !== 'string'
            || (entry.anchor !== null && entry.anchor !== undefined && typeof entry.anchor !== 'string')) {
            throw new Error('Unavailable');
          }
          return {
            sourceId: entry.sourceId,
            kind: entry.kind as ContextText['kind'],
            resourceId: entry.resourceId,
            revision: entry.revision,
            anchor: typeof entry.anchor === 'string' ? entry.anchor : null,
            text: entry.text,
          };
        });
      } catch (cause) {
        if (cause instanceof Error)
          throw cause;
        throw new Error('Unavailable');
      }
    }
  }
  let observedReading: {
    readonly record: ObservedReadingRecord | null;
  } | undefined;
  if (request.kind === 'readingNote' && findNoteOwnersKind(providers) !== undefined) {
    await authorize(store, request);
    try {
      observedReading = await observeLinkedNoteRecord(providers, request.resourceId);
    } catch {
      throw new Error('Unavailable');
    }
  }
  const read = await listWithFiles(store, request, async (db, id) => {
    if (fallbackFiles === null)
      throw new Error('Unavailable');
    try {
      return { kind: 'Ready', value: await fallbackFiles.listHostFiles(db, id) };
    } catch {
      throw new Error('Unavailable');
    }
  }, observedContexts, observedReading);
  if (read.kind === 'Need')
    throw new Error('Unavailable');
  return read.value;
}

export async function listWithFiles(store: AppStore, request: Request, files: (db: Connection, id: string) => Promise<CatalogRead<readonly WorkspaceResourceFile[]>>, observedContexts: readonly ContextText[] | null = null, observedReading?: {
  readonly record: ObservedReadingRecord | null;
}): Promise<CatalogRead<Resource[]>> {
  validateRequest(store, request);
  const targetConfirmed = await confirmedTarget(store, request);
  const admitted = ofResourceKind(store, request) ? await confirmedTrust(store, request.resourceId).catch(() => null) : null;
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Unavailable');
  }
  try {
    const db = guard.raw;
    await validateScope(store, db, request, targetConfirmed);
    const resources: Resource[] = [];
    if (ofResourceKind(store, request)) {
      let id: string;
      try {
        id = parseUuid(request.resourceId);
      } catch {
        throw new Error('Invalid');
      }
      const selected = await files(db, request.resourceId);
      if (selected.kind === 'Need')
        return selected;
      if (selected.value.length > 256)
        throw new Error('Invalid');
      for (const file of selected.value) {
        if (file.kind !== 'image') {
          resources.push({
            group: 'files',
            label: file.relativePath,
            source: '当前稿件',
            input: {
              type: 'mention',
              name: file.relativePath,
              target: {
                kind: 'file',
                sourceId: `writing:${createHash('sha256').update(`${id}/${file.relativePath}`).digest('hex')}`,
                sourceUrl: object('writings', [id, ...file.relativePath.split('/')]),
                resourceId: file.relativePath,
                revision: file.sha256,
              },
            },
          });
        }
      }
      let root = join(store.workspaceResourceDirectory(), id, 'source');
      let exists = false;
      try {
        exists = (await stat(root)).isDirectory();
      } catch { /* Original Path::is_dir returns false on metadata error. */
        /* Original Path::is_dir returns false on metadata error. */
      }
      if (exists && admitted !== null) {
        try {
          root = await realpath(root);
        } catch {
          throw new Error('Unavailable');
        }
        let catalog;
        try {
          catalog = await discoverUnder(root, '.agents/skills', `${request.kind}:${id}`, 8, async (opened) => {
            let trusted: boolean;
            try {
              trusted = await isTrusted(db, id, opened, admitted);
            } catch {
              throw new InstructionReadError('Unavailable');
            }
            if (!trusted)
              throw new InstructionReadError('Unauthorized');
          });
        } catch { /* Untrusted workspaces are not skill search roots. */
          /* Untrusted workspaces are not skill search roots. */
        }
        if (catalog !== undefined) {
          for (const skill of catalog.skills) {
            resources.push({
              group: 'skills',
              label: skill.name,
              source: '当前稿件',
              input: {
                type: 'skill',
                name: skill.name,
                identity: skill.identity,
              },
            });
          }
        }
      }
    } else {
      for (const context of observedContexts ?? await contexts(store, db, request, observedReading)) {
        let path: string;
        if (request.kind !== 'note' && request.kind !== 'readingNote') {
          let anchor: JsonValue = null;
          if (context.anchor !== null) {
            try {
              anchor = decodeJsonValue(Buffer.from(context.anchor));
            } catch { /* Original optional JSON parse defaults to null. */
              /* Original optional JSON parse defaults to null. */
            }
          }
          const parts = [request.resourceId];
          if (isJsonObject(anchor) && typeof anchor.attachmentId === 'string') {
            parts.push(anchor.attachmentId);
          }
          path = object('library', parts);
        } else {
          path = object('notes', [request.resourceId]);
        }
        resources.push({
          group: 'files',
          label: context.resourceId,
          source: '当前宿主',
          input: {
            type: 'mention',
            name: context.resourceId,
            target: {
              kind: 'file',
              sourceId: context.sourceId,
              resourceId: context.resourceId,
              sourceUrl: path,
              revision: context.revision,
            },
          },
        });
      }
    }
    return { kind: 'Ready', value: resources };
  } finally {
    await guard.close();
  }
}

async function contexts(_store: AppStore, db: Connection, request: Request, observedReading?: {
  readonly record: ObservedReadingRecord | null;
}): Promise<ContextText[]> {
  if (request.kind !== 'note' && request.kind !== 'readingNote') {
    throw new Error('Unavailable');
  }
  let id: string;
  try {
    id = parseUuid(request.resourceId);
  } catch {
    throw new Error('Invalid');
  }
  const table = request.kind === 'note' ? 'note_pages' : 'note_blocks';
  let revision: bigint;
  try {
    revision = await scalarInteger(db, `select revision from ${table} where id=?1 and status='active'`, [request.resourceId]);
  } catch {
    throw new Error('Unavailable');
  }
  try {
    return [request.kind === 'note' ? await noteContext.materializeIn(db, {
        pageId: id,
        expectedRevision: revision,
        blockId: null,
      }) : await readingNoteContext.materializeIn(db, { readingNoteId: id, expectedRevision: revision }, observedReading)];
  } catch {
    throw new Error('Unavailable');
  }
}
