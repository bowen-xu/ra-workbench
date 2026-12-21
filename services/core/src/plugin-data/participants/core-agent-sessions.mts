import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {latestPreparedScopeIn} from '../../agent/repository/execution-workspaces.mts';
import {publishRevisionInTransaction} from '../../agent/workspace-submission/workspace/publication.mts';
import {ParticipantError, requireContentAccess, requirePayloadObject, requirePayloadString, type ParticipantContext, type PluginParticipantRegistry} from './index.mts';
import {coreAgentSessionsPreparationActions} from './core-agent-sessions-preparation.mts';

/** The Agent records a package reads while it provides a kind of session (plan 5.18,
 * third step, first item): the conversation's bindings, a saved submission's identity
 * and sources, and its image manifest, each in the caller's active transaction. A
 * package reads only the conversations bound to the kinds of submission it declares.
 * Every action here is a read, so a read operation may use them; the preparation
 * actions that write are registered with them. */

type Binding = {readonly kind: string; readonly resourceId: string};
type Conversation = {readonly archived: boolean; readonly bindings: readonly Binding[]};

/** The conversation and its bindings. A conversation bound to no kind of submission
 * the calling package declares is not its to read. */
export async function conversation(context: ParticipantContext, id: string): Promise<Conversation> {
  let row: Record<string, unknown> | undefined;
  let rows: readonly Record<string, unknown>[];
  try {
    row = await context.db.get('select archived from agent_conversations where id = ?1', id);
    rows = await context.db.all('select resource_kind, resource_id from agent_conversation_bindings where conversation_id = ?1 order by resource_kind, resource_id', id);
  } catch {throw new ParticipantError('storage_error', '会话记录读取失败。');}
  if (row === undefined) throw new ParticipantError('not_found', '会话不存在。');
  const bindings = rows.map(binding => ({kind: String(binding.resource_kind), resourceId: String(binding.resource_id)}));
  if (!bindings.some(binding => context.submissionKinds.includes(binding.kind))) {
    throw new ParticipantError('plugin_participant_scope_denied', '插件只能读取它所提供提交类型的会话记录。');
  }
  return {archived: Boolean(row.archived), bindings};
}

/** The stored input of a submission, as JSON. */
function input(text: string): JsonValue {
  try {return JSON.parse(text) as JsonValue;} catch {throw new ParticipantError('storage_error', '提交记录无效。');}
}

/** The sources of a saved submission as a package checks them: the kind, resource and
 * identity of each source, and its anchor decoded from the stored JSON text. The
 * text of the sources is not part of it. */
function sources(input: JsonValue): readonly {readonly kind: string; readonly resourceId: string; readonly sourceId: string; readonly anchor: JsonValue | null}[] {
  const stored = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Readonly<Record<string, JsonValue>>).context : undefined;
  if (stored === undefined || !Array.isArray(stored)) throw new ParticipantError('storage_error', '提交记录的来源列表无效。');
  const invalid = (): ParticipantError => new ParticipantError('storage_error', '提交记录的来源无效。');
  return stored.map(source => {
    if (source === null || typeof source !== 'object' || Array.isArray(source)) throw invalid();
    const record = source as Readonly<Record<string, JsonValue>>;
    if (typeof record.kind !== 'string' || typeof record.resourceId !== 'string' || typeof record.sourceId !== 'string') throw invalid();
    let anchor: JsonValue | null = null;
    if (record.anchor !== null && record.anchor !== undefined) {
      if (typeof record.anchor !== 'string') throw invalid();
      try {anchor = decodeJsonValue(Buffer.from(record.anchor, 'utf8'));} catch {throw invalid();}
    }
    return {kind: record.kind, resourceId: record.resourceId, sourceId: record.sourceId, anchor};
  });
}

/** The image manifest Core stored for a request, each image with the object it names.
 * The size is an exact integer; text keeps it exact on the wire. */
export async function submissionImages(context: ParticipantContext, conversationId: string, requestId: string): Promise<JsonValue> {
  let images: readonly Record<string, unknown>[];
  try {images = await context.db.all('select source_id, content_sha256, media_type, byte_size, ordinal from agent_submission_images where conversation_id = ?1 and request_id = ?2 order by ordinal', conversationId, requestId);}
  catch {throw new ParticipantError('storage_error', '提交记录读取失败。');}
  const count = (value: unknown): value is bigint | number => typeof value === 'bigint' || typeof value === 'number';
  return images.map(image => {
    if (typeof image.source_id !== 'string' || typeof image.content_sha256 !== 'string' || typeof image.media_type !== 'string' || !count(image.byte_size) || !count(image.ordinal)) {
      throw new ParticipantError('storage_error', '提交记录的图像清单无效。');
    }
    return {sourceId: image.source_id, contentSha256: image.content_sha256, mediaType: image.media_type, byteSize: BigInt(image.byte_size).toString(), ordinal: Number(image.ordinal)};
  });
}

/** The preparation actions (`core-agent-sessions-preparation.mts`) settle Core's records
 * of a submission a package prepares; they are registered beside these reads. */
export function registerCoreAgentSessionsParticipant(registry: PluginParticipantRegistry): void {
  registry.register('core.agent-sessions', {
    readConversation: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '会话读取请求无效。');
        return conversation(context, requirePayloadString(record, 'conversationId', '会话标识无效。'));
      },
    },
    /** Null when the conversation has no submission with that request identity. */
    readSubmission: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '提交读取请求无效。');
        const conversationId = requirePayloadString(record, 'conversationId', '会话标识无效。');
        const requestId = requirePayloadString(record, 'requestId', '提交标识无效。');
        await conversation(context, conversationId);
        let row: Record<string, unknown> | undefined;
        try {row = await context.db.get('select turn_id, context_snapshot_id, input_json from agent_submissions where conversation_id = ?1 and request_id = ?2', conversationId, requestId);}
        catch {throw new ParticipantError('storage_error', '提交记录读取失败。');}
        if (row === undefined) return null;
        if (typeof row.turn_id !== 'string' || typeof row.context_snapshot_id !== 'string' || typeof row.input_json !== 'string') throw new ParticipantError('storage_error', '提交记录无效。');
        return {turnId: row.turn_id, contextSnapshotId: row.context_snapshot_id, sources: sources(input(row.input_json)), images: await submissionImages(context, conversationId, requestId)};
      },
    },
    latestPreparedScope: {
      access: 'read',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '恢复范围查询请求无效。');
        const conversationId = requirePayloadString(record, 'conversationId', '会话标识无效。');
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。');
        await conversation(context, conversationId);
        let found: readonly [string, string] | null;
        try {found = await latestPreparedScopeIn(context.db, conversationId, resourceId);}
        catch {throw new ParticipantError('storage_error', '工作区范围读取失败。');}
        return found === null ? null : {conversationId, resourceId, requestId: found[0], contextSnapshotId: found[1]};
      },
    },
    publishWorkspaceRevision: {
      access: 'write',
      async handle(context, payload) {
        const record = requirePayloadObject(payload, '外部修订发布请求无效。');
        const conversationId = requirePayloadString(record, 'conversationId', '会话标识无效。');
        const requestId = requirePayloadString(record, 'requestId', '提交标识无效。');
        const resourceId = requirePayloadString(record, 'resourceId', '资源标识无效。');
        const contextSnapshotId = requirePayloadString(record, 'contextSnapshotId', '上下文快照标识无效。');
        const rawFiles = record.files;
        if (!Array.isArray(rawFiles)) throw new ParticipantError('invalid_input', '修订文件列表无效。');
        const files = rawFiles.map(item => {
          if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new ParticipantError('invalid_input', '修订文件项无效。');
          const entry = item as {readonly [key: string]: JsonValue};
          const relPath = requirePayloadString(entry, 'path', '修订文件路径无效。');
          const bytesBase64 = requirePayloadString(entry, 'bytesBase64', '修订文件内容无效。');
          const executable = entry.executable === true;
          return {path: relPath, bytes: Buffer.from(bytesBase64, 'base64'), executable};
        });
        await conversation(context, conversationId);
        const content = requireContentAccess(context);
        let published: {readonly proposalId: string; readonly changeCount: number};
        try {
          published = await publishRevisionInTransaction(context.store, context.db, content, {
            conversationId, requestId, resourceId, contextSnapshotId, files,
          });
        } catch {
          throw new ParticipantError('storage_error', '修订变更集发布失败。');
        }
        if (published.changeCount === 0) throw new ParticipantError('invalid_input', '目标版本与当前工作区没有差异。');
        return {proposalId: published.proposalId, changeCount: published.changeCount};
      },
    },
    ...coreAgentSessionsPreparationActions(conversation, submissionImages),
  }, {contentAccess: true});
}
