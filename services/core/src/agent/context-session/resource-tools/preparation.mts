// Original resource_tools/preparation.rs: resolve authorized PDFs before body reads; discovery stays cheap.
import { checkModelSignal, type ToolCall } from '@research-assistant/agent-core/model';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import { DoclingCommandError, DoclingError } from '../../../docling/error.mts';
import { Error } from '../error.mts';
import { ReadSerde, SearchSerde, type ResourceTools, type Entry } from '../resource-tools.mts';
import { find } from './file-handle.mts';
import { filter } from './discovery.mts';
import type { LabelAnswers } from '../label-questions.mts';
import type { InventoryAnswers } from '../inventory-questions.mts';
import type { OwnershipAnswers } from '../ownership-questions.mts';
import { descriptorKey, observeDescriptors } from '../descriptor-questions.mts';
import { isAttachmentResource } from '../sources.mts';

export async function selectedEntries(this: ResourceTools, db: Connection, call: ToolCall, labels?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<Entry[]> {
  let active;
  try {
    active = (await db.get("select exists(select 1 from agent_conversations where id=?1 and archived=0) and not exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type')='turnFinished') as active", [this.record.conversation_id, this.record.turn_id]))?.active;
  } catch {
    throw new Error('Unavailable');
  }
  if (!Boolean(active))
    throw new Error('ConversationUnavailable');
  let entries = await this.entries(db, labels, inventories, ownership);
  if (call.name === 'research_read_source') {
    let args;
    try {
      args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));
    } catch {
      throw new Error('InvalidInput');
    }
    const entry = find(entries, args.sourceId, args.fileId);
    if (args.view === 'structured') {
      if (entry.resource === null || !isAttachmentResource(entry.resource)) {
        throw new Error('InvalidInput');
      }
      const targetKind = entry.resource.kind, targetId = entry.resource.resourceId;
      entries = entries.filter(candidate => candidate.resource !== null && isAttachmentResource(candidate.resource) && candidate.resource.kind === targetKind && candidate.resource.resourceId === targetId);
    } else {
      entries = [entry];
    }
  } else if (call.name === 'research_search_sources') {
    let args;
    try {
      args = SearchSerde.decode(encodeCanonicalJsonValue(call.arguments));
    } catch {
      throw new Error('InvalidInput');
    }
    filter(this, entries, args);
    if (args.sourceId !== null || args.fileId !== null) {
      entries = [find(entries, args.sourceId, args.fileId)];
    }
  }
  return entries;
}

export async function prepareContent(this: ResourceTools, call: ToolCall, signal?: AbortSignal): Promise<void> {
  checkModelSignal(signal);
  if (!['research_read_source', 'research_search_sources'].includes(call.name)) {
    return;
  }
  const pdfs: [string, string][] = [];
  const labels = await this.labelsFor(call, signal);
  const inventories = await this.inventoriesFor(signal);
  const ownership = await this.ownershipFor(signal);
  let selectedEntriesList: Entry[];
  const guard = await this.store.connection();
  try {
    selectedEntriesList = await this.selectedEntries(guard.raw, call, labels, inventories, ownership);
  } finally {
    await guard.close();
  }
  const targets = selectedEntriesList.flatMap(entry => entry.resource !== null && isAttachmentResource(entry.resource) ? [entry.resource] : []);
  if (targets.length === 0)
    return;
  const descriptors = await observeDescriptors(this.store, targets, signal);
  if (descriptors === undefined)
    throw new Error('SourceUnavailable');
  for (const selected of targets) {
    const key = descriptorKey(selected.kind, selected.resourceId, selected.attachmentId);
    const observed = descriptors.get(key);
    if (observed instanceof Error)
      throw observed;
    if (observed == null)
      throw new Error('SourceUnavailable');
    if (!pdfs.some(([id, file]) => id === selected.resourceId && file === observed.memberId)) {
      pdfs.push([selected.resourceId, observed.memberId]);
    }
  }
  for (const [item, attachment] of pdfs) {
    checkModelSignal(signal);
    const labels = await this.labelsFor(call, signal);
    const inventories = await this.inventoriesFor(signal);
    const ownership = await this.ownershipFor(signal);
    const guard = await this.store.connection();
    try {
      if (!(await this.selectedEntries(guard.raw, call, labels, inventories, ownership)).some(entry => entry.resource !== null && isAttachmentResource(entry.resource) && entry.resource.resourceId === item && (entry.resource.attachmentId === null || entry.resource.attachmentId === attachment))) {
        throw new Error('SourceUnavailable');
      }
    } finally {
      await guard.close();
    }
    const preparation = this.store.doclingPreparation();
    if (preparation === undefined)
      continue;
    let run;
    try {
      run = await preparation.ensure(this.store, item, attachment, signal);
      checkModelSignal(signal);
    } catch (cause) {
      checkModelSignal(signal);
      if (cause instanceof Error)
        throw cause;
      if (cause instanceof DoclingError) {
        const commandError = new DoclingCommandError(cause);
        throw new Error('SourceParseFailed', {
          code: commandError.code,
          reason: commandError.message,
          itemId: item,
          attachmentId: attachment,
          ...(cause.timeout?.requestId ? { requestId: cause.timeout.requestId } : {}),
        });
      }
      const reason = cause instanceof globalThis.Error
        ? (cause.message.trim() || cause.name)
        : String(cause ?? 'unknown Docling error');
      throw new Error('SourceParseFailed', {
        code: 'parse_failed',
        reason,
        itemId: item,
        attachmentId: attachment,
      });
    }
    if (!['success', 'partial_success'].includes(run.parseStatus) || run.jsonContent == null) {
      throw new Error('SourceParseFailed', {
        code: 'parse_failed',
        reason: run.errorMessage?.trim() || `Docling parse finished with status "${run.parseStatus}" without structured JSON content`,
        itemId: item,
        attachmentId: attachment,
        ...(run.id ? { parseRunId: run.id } : {}),
      });
    }
  }
}
