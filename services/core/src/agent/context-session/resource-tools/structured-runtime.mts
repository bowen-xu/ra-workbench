import { isJsonObject } from '@research-assistant/agent-core/primitives';
import type { ToolCall } from '@research-assistant/agent-core/model';
import type { ToolOutput } from '@research-assistant/agent-core/runner';
import type { ContextText, SubmissionRecord } from '@research-assistant/agent-core/submission';
import { object } from '@research-assistant/agent-core/text-patch/address';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { Failure, FailureCause } from '../../../ai/structured-resource-validation/flow.mts';
import { SafeDatabaseError } from '../../../runtime-plugins/native/safe-database-error.mts';
import type { Connection } from '../../../storage/connection.mts';
import type { AppStore } from '../../../storage/index.mts';
import type { OwnedWorkspaceScope } from '../../workspace-resources.mts';
import { evaluate } from '../../source-tools.mts';
import { Error } from '../error.mts';
import { isAttachmentResource } from '../sources.mts';
import { ResourceTools, ReadSerde, withoutVersions, encode } from '../resource-tools.mts';
import type { LabelAnswers } from '../label-questions.mts';
import type { InventoryAnswers } from '../inventory-questions.mts';
import type { OwnershipAnswers } from '../ownership-questions.mts';
import { find, id as fileId } from './file-handle.mts';
import { name } from './discovery.mts';
import { address } from './source-link.mts';

export class ProofFailure extends globalThis.Error {
  constructor(readonly failure: Failure<Error>, readonly confirmed: boolean) {
    super(String(failure.error));
  }
}

function errorOutput(record: SubmissionRecord, call: ToolCall, message: string): ToolOutput {
  return {
    content: encode({
      error: message,
      requestId: record.request_id,
      turnId: record.turn_id,
      callId: call.callId,
      guidance: 'Re-list resources or re-read current authorized content; never use the original PDF as a fallback.',
    }),
    is_error: true,
  };
}

export async function runtimeStructuredRead(this: ResourceTools, call: ToolCall, signal?: AbortSignal): Promise<ToolOutput | null> {
  if (call.name !== 'research_read_source' || !isJsonObject(call.arguments) || call.arguments.view !== 'structured') {
    return null;
  }
  const providers = this.store.contextSourceProviders();
  const kind = providers?.findByQuestion('structuredView') ?? null;
  if (providers === null || kind === null) {
    return errorOutput(this.record, call, '当前会话未安装提供结构化来源视图的插件。');
  }
  // Observe plugin-provided labels and ownership alongside inventories before taking a SQL connection.
  const labels = await this.labelsFor(call, signal);
  const inventories = await this.inventoriesFor(signal);
  const ownership = await this.ownershipFor(signal);
  let authorized: AuthorizedStructuredRead;
  const guard = await this.store.connection();
  try {
    authorized = await capture(this.store, this.record, guard.raw, call, this.scope, inventories, labels, ownership);
  } catch (cause) {
    return errorOutput(this.record, call, cause instanceof globalThis.Error ? cause.message : String(cause));
  } finally {
    await guard.close();
  }
  let reply: unknown;
  try {
    reply = await providers.question(kind, 'structuredView', {
      ownerId: authorized.ownerId,
      attachmentId: authorized.attachmentId,
      pageIndex: authorized.pageIndex,
    }, signal);
  } catch (cause) {
    return errorOutput(this.record, call, cause instanceof globalThis.Error ? cause.message : String(cause));
  }
  if (!isJsonObject(reply as JsonValue) || typeof (reply as Record<string, unknown>).snapshotId !== 'string' || !('value' in (reply as Record<string, unknown>))) {
    return errorOutput(this.record, call, '插件返回的结构化来源视图格式无效。');
  }
  const replyObj = reply as Readonly<Record<string, JsonValue>>;
  const writeGuard = await this.store.connection();
  try {
    const published = await publish(writeGuard.raw, this.record, call, authorized, replyObj.snapshotId as string, replyObj.value!);
    return { content: encode(published), is_error: false };
  } catch (cause) {
    return errorOutput(this.record, call, cause instanceof globalThis.Error ? cause.message : String(cause));
  } finally {
    await writeGuard.close();
  }
}

export interface AuthorizedStructuredRead {
  ownerId: string;
  attachmentId: string;
  pageIndex: number | null;
  scopes: [string, number | null][];
  identity: ContextText;
  name: string;
  sourceUrl: string | null;
  fileId: string | null;
}

export async function capture(store: AppStore, record: SubmissionRecord, db: Connection, call: ToolCall, scope: OwnedWorkspaceScope | null, inventories?: InventoryAnswers, labels?: LabelAnswers, ownership?: OwnershipAnswers): Promise<AuthorizedStructuredRead> {
  let args;
  try {
    args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));
  } catch {
    throw new Error('InvalidInput');
  }
  if (call.name !== 'research_read_source' || args.view !== 'structured') {
    throw new Error('InvalidInput');
  }
  const tools = new ResourceTools(store, record, scope);
  const entries = await tools.selectedEntries(db, call, labels, inventories, ownership);
  const entry = find(entries, args.sourceId, args.fileId);
  const selected = entry.resource;
  if (selected === null || !isAttachmentResource(selected) || selected.attachmentId === null) {
    throw new Error('InvalidInput');
  }
  const scopes = (await tools.entries(db, labels, inventories, ownership)).flatMap(entry => entry.resource !== null && isAttachmentResource(entry.resource) && entry.resource.kind === selected.kind && entry.resource.resourceId === selected.resourceId && entry.resource.attachmentId !== null ? [[entry.resource.attachmentId, entry.resource.pageIndex] as [string, number | null]] : []);
  scopes.sort(([a, x], [b, y]) => Buffer.compare(Buffer.from(a), Buffer.from(b)) || (x === null ? y === null ? 0 : -1 : y === null ? 1 : x - y));
  const unique = scopes.filter((item, index) => index === 0 || item[0] !== scopes[index - 1]![0] || item[1] !== scopes[index - 1]![1]);
  return {
    ownerId: selected.resourceId,
    attachmentId: selected.attachmentId,
    pageIndex: selected.pageIndex,
    scopes: unique,
    identity: { ...entry.identity },
    name: name(entry),
    sourceUrl: address(entry),
    fileId: fileId(entry),
  };
}

export async function publish(db: Connection, record: SubmissionRecord, call: ToolCall, authorized: AuthorizedStructuredRead, snapshot: string, value: JsonValue): Promise<JsonValue> {
  let args;
  try {
    args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));
  } catch {
    throw new ProofFailure(Failure.original(new Error('InvalidInput')), false);
  }
  const proof = {
    kind: 'structuredEvidenceRead',
    ownerId: authorized.ownerId,
    snapshotId: snapshot,
    scopes: authorized.scopes,
  };
  const path = object('library', [authorized.ownerId]);
  try {
    await db.run('insert into agent_text_read_scopes(conversation_id,scope_request_id,path,version,snapshot_json) values(?1,?2,?3,?4,?5) on conflict(conversation_id,scope_request_id,path) do update set version=excluded.version,snapshot_json=excluded.snapshot_json', [record.conversation_id, record.request_id, path, snapshot, encode(proof)]);
  } catch (cause) {
    throw new ProofFailure(new Failure(new Error('Unavailable'), FailureCause.SourceDatabase(SafeDatabaseError.sql('source-proof', cause))), false);
  }
  const source = {
    ...authorized.identity,
    text: encode(value),
    revision: snapshot,
  };
  let result;
  try {
    result = withoutVersions(evaluate({ ...record, input: { ...record.input, context: [source] } }, {
      ...call,
      arguments: {
        sourceId: authorized.identity.sourceId,
        startChar: args.startChar,
        maxChars: args.maxChars,
      },
    }));
  } catch {
    throw new ProofFailure(Failure.original(new Error('InvalidInput')), true);
  }
  result.name = authorized.name;
  if (authorized.sourceUrl !== null)
    result.sourceUrl = authorized.sourceUrl;
  if (authorized.fileId !== null)
    result.fileId = authorized.fileId;
  return result;
}
