/** Generic plugin-backed TextBackend for editable text resources declared in `manifest.agent.textResources`. */
import { createHash } from 'node:crypto';
import type { AppStore } from '../../storage/index.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { TargetResultSerde, type TextBackend, type TextChange, type TextSnapshot, type TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { TextResourceProvider } from '../../plugin-data/text-resources.mts';
import { resolveContextResourceAccess, turnCreatedKey } from '../context-resource-access.mts';
import * as configuration from '../context-session/configuration.mts';
import * as journal from './journal.mts';
import * as patchJournal from './patch-journal.mts';
import { TargetsSerde } from './note/receipt.mts';
import { field, jsonText, requireObject, errorText } from './json.mts';
import { TEXT_SQL } from './original-sql.mts';

interface ResolvedTarget {
  readonly kind: 'object' | 'catalog';
  readonly id: string;
  readonly ownerId: string | null;
  readonly resourceType: string;
  readonly title: string;
  readonly sourceUri: string;
}

function parseVersion(version: string): {
  expectedRevision: number;
  expectedDraftRevision: number | null;
} {
  const parts = version.split(':');
  const rev = Number(parts[1] ?? '0');
  const draftId = parts[2] ?? '';
  const draftRev = Number(parts[3] ?? '0');
  return {
    expectedRevision: Number.isSafeInteger(rev) && rev >= 0 ? rev : 0,
    expectedDraftRevision: draftId !== '' && Number.isSafeInteger(draftRev) && draftRev >= 0 ? draftRev : null,
  };
}

export class PluginTextBackend implements TextBackend {
  private readonly turnCreatedKeys = new Set<string>();
  constructor(readonly store: AppStore, readonly record: SubmissionRecord, readonly provider: TextResourceProvider) { }
  private assertAuthorized(target: ResolvedTarget, write: boolean): void {
    const access = resolveContextResourceAccess(this.record, {
      resourceId: target.id,
      ownerId: target.ownerId,
      catalogId: target.kind === 'catalog' ? target.id : null,
      turnCreatedKeys: this.turnCreatedKeys,
    });
    if (write) {
      if (access === 'none') {
        throw new Error(
          target.kind === 'catalog'
            ? '目标目录尚未加入当前会话上下文，禁止新建；请先在上下文管理器中添加该目录并开启写入权限。'
            : '目标资源尚未加入当前会话上下文，禁止修改；请先在上下文管理器中添加该资源并开启「读写」权限。',
        );
      }
      if (access !== 'readWrite') {
        throw new Error(
          target.kind === 'catalog'
            ? '目标目录在当前会话上下文中仅为「只读」权限，禁止新建；请先在上下文管理器中开启「可新建/读写」权限。'
            : '目标资源在当前会话上下文中仅为「只读」权限，禁止修改；请先在上下文管理器中将其切换为「读写」权限。',
        );
      }
      return;
    }
    if (access === 'none') {
      throw new Error('目标资源尚未加入当前会话上下文，无法读取；请先在上下文管理器中添加该资源。');
    }
  }
  private async resolvePath(pathValue: string): Promise<ResolvedTarget> {
    const providers = this.store.textResources();
    if (providers === null)
      throw new Error('文本资源插件不可用');
    const raw = await providers.inspect(this.provider, { action: 'resolve', path: pathValue });
    if (!isJsonObject(raw as JsonValue))
      throw new Error('找不到文件对象');
    const obj = raw as Readonly<Record<string, JsonValue>>;
    if ((obj.kind !== 'object' && obj.kind !== 'catalog') || typeof obj.id !== 'string' || typeof obj.sourceUri !== 'string') {
      throw new Error('找不到文件对象');
    }
    return {
      kind: obj.kind,
      id: obj.id,
      ownerId: typeof obj.ownerId === 'string' ? obj.ownerId : null,
      resourceType: typeof obj.resourceType === 'string' ? obj.resourceType : 'resource',
      title: typeof obj.title === 'string' ? obj.title : obj.id,
      sourceUri: obj.sourceUri,
    };
  }
  async read(pathValue: string, saved: boolean, remember: boolean): Promise<TextSnapshot> {
    const target = await this.resolvePath(pathValue);
    if (target.kind === 'catalog') {
      throw new Error('catalog directory has no text body; use Add File to create a draft');
    }
    this.assertAuthorized(target, false);
    const providers = this.store.textResources()!;
    const raw = await providers.inspect(this.provider, {
      action: 'read',
      id: target.id,
      saved,
      conversationId: this.record.conversation_id,
    });
    if (!isJsonObject(raw as JsonValue))
      throw new Error('无法读取文本资源');
    const obj = raw as Readonly<Record<string, JsonValue>>;
    const snapshot: TextSnapshot = {
      path: pathValue,
      name: typeof obj.name === 'string' ? obj.name : target.title,
      text: typeof obj.text === 'string' ? obj.text : '',
      version: typeof obj.version === 'string' ? obj.version : 'v0',
    };
    if (remember) {
      const db = await this.store.connection();
      try {
        await journal.remember(db.raw, this.record, snapshot);
      } finally {
        await db.close();
      }
    }
    return snapshot;
  }
  async preflight(changes: readonly TextChange[]): Promise<void> {
    for (const change of changes) {
      const target = await this.resolvePath(change.path);
      if (change.destination !== null || change.after === null) {
        throw new Error('managed text resources cannot be moved or deleted by text patches');
      }
      this.assertAuthorized(target, true);
      if (change.before === null) {
        if (target.kind !== 'catalog') {
          throw new Error('Add File requires the authorized catalog directory; existing objects use Update File');
        }
      } else {
        const current = await this.read(change.path, false, false);
        if (change.before.version !== current.version || change.before.text !== current.text) {
          throw new Error('resource changed after patch preparation; read again');
        }
      }
    }
  }
  async query(requestId: string): Promise<TargetResult[] | null> {
    const db = await this.store.connection();
    try {
      const row = await db.raw.get(TEXT_SQL['structured/backend.rs:query'][0], [this.record.conversation_id, requestId]);
      if (!row)
        return null;
      const value = decodeJsonValue(Buffer.from(String(row.results_json)));
      const results = TargetsSerde.decode(encodeJsonValue(field(value, 'targets') ?? null));
      return results.length === 0 ? null : results;
    } catch (cause) {
      throw new Error(jsonText(patchJournal.targetDiagnostic(this.record, requestId, 'target-query', cause)));
    } finally {
      await db.close();
    }
  }
  async commit(requestId: string, changes: TextChange[]): Promise<TargetResult[]> {
    const cloned = structuredClone(changes);
    try {
      const prior = await this.query(requestId);
      if (prior !== null)
        return prior;
    } catch (cause) {
      return patchJournal.unknownChanges(cloned, patchJournal.unavailableReceipt(this.record, requestId, errorText(cause)));
    }
    const providers = this.store.textResources();
    if (providers === null) {
      return patchJournal.unknownChanges(cloned, patchJournal.unavailableReceipt(this.record, requestId, '文本资源插件不可用'));
    }
    const observed = cloned.some(change => change.before === null)
      ? await configuration.observeStoredConfiguration(this.store, this.record.conversation_id) : undefined;
    const results: TargetResult[] = [];
    for (const change of cloned) {
      let target: ResolvedTarget;
      try {
        target = await this.resolvePath(change.path);
        this.assertAuthorized(target, true);
      } catch (cause) {
        results.push({
          path: change.path,
          name: null,
          status: 'failed',
          message: errorText(cause),
          changeId: null,
          generation: null,
        });
        break;
      }
      const isCreate = change.before === null;
      const version = change.before === null ? { expectedRevision: 0, expectedDraftRevision: null } : parseVersion(change.before.version);
      const opId = `text:${createHash('sha256').update(`${requestId}:${change.path}`).digest('hex')}`;
      let reply: unknown;
      try {
        reply = await providers.write(this.provider, {
          path: change.path,
          targetId: target.id,
          isCreate,
          afterText: change.after ?? '',
          expectedRevision: version.expectedRevision,
          expectedDraftRevision: version.expectedDraftRevision,
          requestId: opId,
          conversationId: this.record.conversation_id,
          submissionId: this.record.request_id,
        });
      } catch (cause) {
        results.push({
          path: change.path,
          name: target.title,
          status: 'unknown',
          message: jsonText(patchJournal.unavailableReceipt(this.record, requestId, errorText(cause))),
          changeId: null,
          generation: null,
        });
        break;
      }
      if (!isJsonObject(reply as JsonValue)) {
        results.push({
          path: change.path,
          name: target.title,
          status: 'unknown',
          message: jsonText(patchJournal.unavailableReceipt(this.record, requestId, '插件写入响应格式无效')),
          changeId: null,
          generation: null,
        });
        break;
      }
      const obj = reply as Readonly<Record<string, JsonValue>>;
      const status = obj.status === 'applied' ? 'applied' : 'failed';
      const resourceId = typeof obj.resourceId === 'string' ? obj.resourceId : target.id;
      const ownerId = typeof obj.ownerId === 'string' ? obj.ownerId : target.ownerId;
      const name = typeof obj.name === 'string' ? obj.name : target.title;
      const feedback = obj.feedback ?? {
        status,
        resourceId,
        guidance: status === 'applied' ? 'Saved.' : 'Validation failed.',
      };
      const changeId = typeof obj.changeId === 'string' ? obj.changeId : null;
      if (isCreate && status === 'applied') {
        this.turnCreatedKeys.add(turnCreatedKey(null, resourceId));
        const db = await this.store.connection();
        try {
          await configuration.addCreatedIn(db.raw, this.record.conversation_id, {
            kind: 'structuredObject',
            resourceId,
            access: 'readWrite',
          }, this.store.workspaceResourceSource(), observed, name);
        } catch { }
        finally {
          await db.close();
        }
      }
      await this.store.notifyStructuredResourceChanged(resourceId, ownerId);
      results.push({
        path: change.path,
        name,
        status,
        message: jsonText(feedback),
        changeId,
        generation: null,
      });
      if (status !== 'applied')
        break;
    }
    const db = await this.store.connection();
    try {
      await journal.beginSql(db.raw, this.record.conversation_id, requestId, requestId);
      await journal.recordSql(
        db.raw,
        this.record.conversation_id,
        requestId,
        { targets: decodeJsonValue(TargetsSerde.encode(results)) },
        !results.some(result => result.status === 'unknown'),
      );
    } catch { }
    finally {
      await db.close();
    }
    return results;
  }
}

export async function readPluginTextMetadata(store: AppStore, record: SubmissionRecord, pathValue: string, saved: boolean, result: Record<string, JsonValue>): Promise<void> {
  const providers = store.textResources();
  const provider = providers?.matchPath(pathValue) ?? null;
  if (providers === null || provider === null)
    return;
  let target: unknown;
  try {
    target = await providers.inspect(provider, { action: 'resolve', path: pathValue });
  } catch {
    return;
  }
  if (!isJsonObject(target as JsonValue) || (target as Record<string, JsonValue>).kind !== 'object') {
    return;
  }
  const id = String((target as Record<string, JsonValue>).id);
  let raw: unknown;
  try {
    raw = await providers.inspect(provider, {
      action: 'read',
      id,
      saved,
      conversationId: record.conversation_id,
    });
  } catch {
    return;
  }
  if (!isJsonObject(raw as JsonValue))
    return;
  const obj = raw as Readonly<Record<string, JsonValue>>;
  if (typeof obj.version === 'string' && result.version !== obj.version) {
    throw new Error('resource changed while reading; read again');
  }
  if (isJsonObject(obj.metadata))
    Object.assign(result, obj.metadata);
}

export function validationDeclined(feedback: JsonValue): boolean {
  const errors = field(feedback, 'errors');
  return field(feedback, 'status') === 'invalid' && typeof field(feedback, 'resourceId') === 'string'
    && Array.isArray(errors) && errors.length !== 0
    && errors.every(issue => [
      "invalid_json",
      "invalid_type",
      "invalid_content",
      "invalid_manual_content",
      "invalid_evidence",
      "template_mismatch",
    ].includes(field(issue, 'code') as string));
}

export function publicFeedback(result: JsonValue): void {
  const targets = field(result, 'targets');
  if (!Array.isArray(targets))
    return;
  for (const target of targets) {
    const message = field(target, 'message');
    if (typeof message !== 'string')
      continue;
    try {
      const feedback = decodeJsonValue(Buffer.from(message));
      if (typeof field(feedback, 'resourceId') !== 'string')
        continue;
      const value = requireObject(feedback), fields = requireObject(target);
      delete value.savedDiff;
      fields.structuredResource = value;
      fields.message = field(feedback, 'guidance') ?? null;
    } catch { }
  }
}
const PlainTargetsSerde = defineSerde<TargetResult[]>({ kind: 'array', item: TargetResultSerde.shape });

export function decodeTargets(input: JsonValue): TargetResult[] {
  const value = structuredClone(input);
  if (!Array.isArray(value))
    throw new Error('invalid patch target list');
  for (const target of value) {
    const fields = requireObject(target), feedback = fields.structuredResource;
    if (feedback !== undefined) {
      delete fields.structuredResource;
      if (typeof field(feedback, 'resourceId') !== 'string' || typeof field(feedback, 'guidance') !== 'string' || field(feedback, 'guidance') !== fields.message) {
        throw new Error('invalid owned resource result projection');
      }
      fields.message = jsonText(feedback);
    }
  }
  try {
    return PlainTargetsSerde.decode(encodeJsonValue(value));
  } catch {
    throw new Error('invalid patch target result');
  }
}
