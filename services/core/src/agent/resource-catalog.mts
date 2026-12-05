import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original agent/resource_catalog.rs, c54f796. Host-bound identities never grant renderer file access.
import {createHash} from 'node:crypto';
import {stat, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {defineSerde, readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {BindingKind} from '@research-assistant/agent-core/conversation';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {UserInputSerde, type UserInput} from '@research-assistant/agent-core/user-input';
import {object} from '@research-assistant/agent-core/text-patch/address';
import type {Input} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {materializeSubmissionContext} from '../ai/paper-context/agent-preview.mts';
import * as noteContext from '../notes/agent-context.mts';
import * as readingNoteContext from '../notes/reading-agent-context.mts';
import {list as listNative} from '../runtime-plugins/project-files/host-resources.mts';
import {NativeHostError} from '../runtime-plugins/native/diagnostics.mts';
import {bindingTargetQuery} from './repository/catalog.mts';
import {confirmBindingTarget, SessionKindFailure} from './session-kinds.mts';
import {discoverUnder} from './skills/discovery.mts';
import {isTrusted, confirmed as confirmedTrust} from './repository/instruction-trust.mts';
import {InstructionReadError} from './instructions.mts';
import type {WritingResourceFile} from './writing-resources.mts';
import {commandWorker} from './resource-command-worker.mts';
export interface Request {conversationId: string; kind: string; resourceId: string}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, kind: {shape: {kind: 'string'}}, resourceId: {shape: {kind: 'string'}}}});
export interface Resource {group: string; label: string; source: string; input: UserInput}
export const ResourceSerde = defineSerde<Resource>({kind: 'struct', denyUnknown: false, fields: {group: {shape: {kind: 'string'}}, label: {shape: {kind: 'string'}}, source: {shape: {kind: 'string'}}, input: {shape: UserInputSerde.shape}}});
export class Error extends globalThis.Error {
  constructor(readonly kind: 'Invalid' | 'Unbound' | 'Unavailable' | 'Native', readonly original: NativeHostError | null = null) {super(kind); this.name = 'ResourceCatalogError';}
  toJSON(): JsonValue {return this.kind === 'Native' ? this.original!.toJSON() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('resource catalog error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export type CatalogRead<T> = {kind: 'Ready'; value: T} | {kind: 'Need'; input: Input};
const uuid = defineSerde<string>({kind: 'uuid'});
const parseUuid = (value: string): string => readShape(uuid.shape, value) as string;
export const agentListHostResources = (store: AppStore, request: Request): Promise<Resource[]> => listCurrent(store, request);
export async function listCurrent(store: AppStore, request: Request): Promise<Resource[]> {
  const binding = store.nativeWritingContext(); if (request.kind === 'manuscript' && binding !== null) return [...await listNative(binding, store, request)];
  return commandWorker(() => list(store, request), () => new Error('Unavailable'));
}
function hostKind(value: string): value is BindingKind {return ['manuscript', 'paper', 'note', 'readingNote'].includes(value);}
function validateRequest(request: Request): void {if (isNilUuid(request.conversationId) || rustTrim(request.resourceId) === '' || Buffer.byteLength(request.resourceId) > 1024 || !hostKind(request.kind)) throw new Error('Invalid');}
async function scalarInteger(db: Connection, sql: string, params: readonly string[]): Promise<bigint> {
  const row = await db.get(sql, [...params]);
  if (row === undefined) throw new globalThis.Error('QueryReturnedNoRows');
  const value = Object.values(row)[0];
  if (typeof value !== 'number' && typeof value !== 'bigint') throw new globalThis.Error('InvalidSqlInteger');
  return toI64(value);
}
async function validateScope(db: Connection, request: Request, targetConfirmed: boolean): Promise<void> {
  let bound: boolean; try {bound = await scalarInteger(db, 'select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind=?2 and b.resource_id=?3 and c.archived=0)', [request.conversationId, request.kind, request.resourceId]) !== 0n;} catch {throw new Error('Unavailable');}
  if (bound) return;
  let exists: boolean; try {exists = await scalarInteger(db, 'select exists(select 1 from agent_conversations where id=?1)', [request.conversationId]) !== 0n;} catch {throw new Error('Unavailable');}
  if (exists) throw new Error('Unbound');
  if (!hostKind(request.kind)) throw new Error('Invalid');
  // A kind a package provides is the package's answer, given before Core took its connection.
  const target = bindingTargetQuery(request.kind);
  try {exists = target === undefined ? targetConfirmed : await scalarInteger(db, target, [request.resourceId]) !== 0n;} catch {throw new Error('Unavailable');}
  if (!exists) throw new Error('Unbound');
}
/** A kind a package provides is the package's answer, asked before Core takes its connection; a resource it does not have is unbound. */
/** A request over the resource kind a package provides. */
const ofResourceKind = (request: Request): boolean => request.kind === 'manuscript';
async function confirmedTarget(store: AppStore, request: Request): Promise<boolean> {
  try {return await confirmBindingTarget(store.sessionKinds(), request);}
  catch (cause) {if (!(cause instanceof SessionKindFailure)) throw cause; throw new Error(cause.kind === 'unbound' ? 'Unbound' : 'Unavailable');}
}
export async function authorize(store: AppStore, request: Request): Promise<void> {
  validateRequest(request);
  const targetConfirmed = await confirmedTarget(store, request);
  let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');}
  try {await validateScope(guard.raw, request, targetConfirmed); if (ofResourceKind(request)) try {parseUuid(request.resourceId);} catch {throw new Error('Invalid');}} finally {await guard.close();}
}
export async function list(store: AppStore, request: Request): Promise<Resource[]> {
  const read = await listWithFiles(store, request, async (db, id) => {const source = store.writingResourceSource(); if (source === null) throw new Error('Unavailable'); try {return {kind: 'Ready', value: await source.listHostFiles(db, id)};} catch {throw new Error('Unavailable');}});
  if (read.kind === 'Need') throw new Error('Unavailable'); return read.value;
}
export async function listWithFiles(store: AppStore, request: Request, files: (db: Connection, id: string) => Promise<CatalogRead<readonly WritingResourceFile[]>>): Promise<CatalogRead<Resource[]>> {
  validateRequest(request); const targetConfirmed = await confirmedTarget(store, request), admitted = ofResourceKind(request) ? await confirmedTrust(store, request.resourceId).catch(() => null) : null; let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');}
  try {
    const db = guard.raw; await validateScope(db, request, targetConfirmed); const resources: Resource[] = [];
    if (ofResourceKind(request)) {
      let id: string; try {id = parseUuid(request.resourceId);} catch {throw new Error('Invalid');}
      const selected = await files(db, request.resourceId); if (selected.kind === 'Need') return selected;
      if (selected.value.length > 256) throw new Error('Invalid');
      for (const file of selected.value) if (file.kind !== 'image') resources.push({group: 'files', label: file.relativePath, source: '当前稿件', input: {type: 'mention', name: file.relativePath, target: {kind: 'file', sourceId: `writing:${createHash('sha256').update(`${id}/${file.relativePath}`).digest('hex')}`, sourceUrl: object('writings', [id, ...file.relativePath.split('/')]), resourceId: file.relativePath, revision: file.sha256}}});
      let root = join(store.manuscriptDirectory(), id, 'source'), exists = false; try {exists = (await stat(root)).isDirectory();} catch {/* Original Path::is_dir returns false on metadata error. */}
      if (exists && admitted !== null) {
        try {root = await realpath(root);} catch {throw new Error('Unavailable');}
        let catalog; try {catalog = await discoverUnder(root, '.agents/skills', `manuscript:${id}`, 8, async opened => {let trusted: boolean; try {trusted = await isTrusted(db, id, opened, admitted);} catch {throw new InstructionReadError('Unavailable');} if (!trusted) throw new InstructionReadError('Unauthorized');});} catch {/* Untrusted workspaces are not skill search roots. */}
        if (catalog !== undefined) for (const skill of catalog.skills) resources.push({group: 'skills', label: skill.name, source: '当前稿件', input: {type: 'skill', name: skill.name, identity: skill.identity}});
      }
    } else {
      let source; try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
      for (const context of await contexts(source, db, request)) {
        let path: string;
        if (request.kind === 'paper') {let anchor: JsonValue = null; if (context.anchor !== null) try {anchor = decodeJsonValue(Buffer.from(context.anchor));} catch {/* Original optional JSON parse defaults to null. */} const parts = [request.resourceId]; if (isJsonObject(anchor) && typeof anchor.attachmentId === 'string') parts.push(anchor.attachmentId); path = object('library', parts);}
        else path = object('notes', [request.resourceId]);
        resources.push({group: 'files', label: context.resourceId, source: '当前宿主', input: {type: 'mention', name: context.resourceId, target: {kind: 'file', sourceId: context.sourceId, resourceId: context.resourceId, sourceUrl: path, revision: context.revision}}});
      }
    }
    return {kind: 'Ready', value: resources};
  } finally {await guard.close();}
}
async function contexts(source: PaperReadingSource, db: Connection, request: Request): Promise<ContextText[]> {
  if (request.kind === 'paper') {let snapshot; try {snapshot = await source.latest(db, request.resourceId);} catch {throw new Error('Unavailable');} if (snapshot === null) return []; try {return await materializeSubmissionContext(source, db, request.resourceId, snapshot[0], snapshot[1]);} catch {throw new Error('Unavailable');}}
  if (request.kind !== 'note' && request.kind !== 'readingNote') throw new Error('Invalid');
  let id: string; try {id = parseUuid(request.resourceId);} catch {throw new Error('Invalid');}
  const table = request.kind === 'note' ? 'note_pages' : 'note_blocks'; let revision: bigint;
  try {revision = await scalarInteger(db, `select revision from ${table} where id=?1 and status='active'`, [request.resourceId]);} catch {throw new Error('Unavailable');}
  try {return [request.kind === 'note' ? await noteContext.materializeIn(db, {pageId: id, expectedRevision: revision, blockId: null}) : await readingNoteContext.materializeIn(db, {readingNoteId: id, expectedRevision: revision})];} catch {throw new Error('Unavailable');}
}
