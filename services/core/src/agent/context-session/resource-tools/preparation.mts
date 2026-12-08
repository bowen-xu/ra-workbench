// Original resource_tools/preparation.rs: resolve authorized PDFs before body reads; discovery stays cheap.
import {checkModelSignal,type ToolCall} from '@research-assistant/agent-core/model';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../storage/connection.mts';
import {Error} from '../error.mts';
import {ReadSerde, SearchSerde, type ResourceTools, type Entry} from '../resource-tools.mts';
import {find} from './file-handle.mts';
import {filter} from './discovery.mts';
import type {LabelAnswers} from '../label-questions.mts';
import type {InventoryAnswers} from '../inventory-questions.mts';
import type {OwnershipAnswers} from '../ownership-questions.mts';
export async function selectedEntries(this: ResourceTools, db: Connection, call: ToolCall, labels?: LabelAnswers, inventories?: InventoryAnswers, ownership?: OwnershipAnswers): Promise<Entry[]> {
  let active; try {active = (await db.get("select exists(select 1 from agent_conversations where id=?1 and archived=0) and not exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.turnId')=?2 and json_extract(payload_json,'$.payload.type')='turnFinished') as active", [this.record.conversation_id, this.record.turn_id]))?.active;} catch {throw new Error('Unavailable');} if (!Boolean(active)) throw new Error('ConversationUnavailable'); let entries = await this.entries(db, labels, inventories, ownership);
  if (call.name === 'research_read_source') {let args; try {args = ReadSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new Error('InvalidInput');} const entry = find(entries, args.sourceId, args.fileId); if (args.view === 'structured') {if (entry.resource?.kind !== 'paper') throw new Error('InvalidInput'); const paper = entry.resource.resourceId; entries = entries.filter(candidate => candidate.resource?.kind === 'paper' && candidate.resource.resourceId === paper);} else entries = [entry];}
  else if (call.name === 'research_search_sources') {let args; try {args = SearchSerde.decode(encodeCanonicalJsonValue(call.arguments));} catch {throw new Error('InvalidInput');} filter(this, entries, args); if (args.sourceId !== null || args.fileId !== null) entries = [find(entries, args.sourceId, args.fileId)];} return entries;
}
export async function prepareContent(this: ResourceTools, call: ToolCall,signal?:AbortSignal): Promise<void> {
  checkModelSignal(signal);
  if (!['research_read_source', 'research_search_sources'].includes(call.name)) return; const pdfs: [string, string][] = []; const labels = await this.labelsFor(call, signal); const inventories = await this.inventoriesFor(signal); const ownership = await this.ownershipFor(signal); const guard = await this.store.connection();
  try {for (const entry of await this.selectedEntries(guard.raw, call, labels, inventories, ownership)) if (entry.resource?.kind === 'paper') {const selected = entry.resource; let row; try {row = await guard.raw.get("select a.id from attachments a join bibliographic_items i on i.id=a.item_id where i.id=?1 and i.trashed_at is null and a.attachment_kind='pdf' and (?2 is null or a.id=?2) order by a.created_at,a.id limit 1", [selected.resourceId, selected.attachmentId]); if (row === undefined || typeof row.id !== 'string') throw new Error('SourceUnavailable');} catch {throw new Error('SourceUnavailable');} if (!pdfs.some(([id, file]) => id === selected.resourceId && file === row.id)) pdfs.push([selected.resourceId, row.id]);}} finally {await guard.close();}
  for (const [item, attachment] of pdfs) {
    checkModelSignal(signal);
    const labels = await this.labelsFor(call, signal);
    const inventories = await this.inventoriesFor(signal);
    const ownership = await this.ownershipFor(signal);
    const guard = await this.store.connection(); try {if (!(await this.selectedEntries(guard.raw, call, labels, inventories, ownership)).some(entry => entry.resource?.kind === 'paper' && entry.resource.resourceId === item && (entry.resource.attachmentId === null || entry.resource.attachmentId === attachment))) throw new Error('SourceUnavailable');} finally {await guard.close();}
    const preparation = this.store.doclingPreparation(); if (preparation === undefined) continue; let run; try {run = await preparation.ensure(this.store, item, attachment,signal);checkModelSignal(signal);} catch {checkModelSignal(signal);throw new Error('PaperParseFailed');} if (!['success', 'partial_success'].includes(run.parseStatus) || run.jsonContent == null) throw new Error('PaperParseFailed');
  }
}
