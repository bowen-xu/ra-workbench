// Original core/ai/structured_sources.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {PaperReadingSource} from './paper-reading-source.mts';
import type {PaperAiReadingContextItem} from './paper-reading-contracts.mts';
import {buildPaperContext, persistSnapshot} from './paper-context/index.mts';
import {AiError} from './error.mts';
export interface FrozenStructuredSources {snapshotId: string; text: string}
export type AuthorizedPages = Map<string, Set<number> | null>;
export async function freezeStructuredSources(source: PaperReadingSource, db: Connection, paper: string, scopes: readonly (readonly [string, number | null])[]): Promise<FrozenStructuredSources> {
  try {const allowed = authorizedPages(scopes), attachments = [...allowed.keys()].sort((a,b) => Buffer.compare(Buffer.from(a),Buffer.from(b))); const prepared = (await buildPaperContext(source, db, paper, attachments)).intoReadingResult(null, null); if (prepared.attachmentStatuses.some(value => value.parseStatus !== 'available')) throw new AiError('InvalidInput', '授权 PDF 的 Docling 解析尚不可用');
    const contextItems = restrictItems(prepared.contextItems, allowed); const restricted = {...prepared, contextItems, imageRequests: [], textItemCount: BigInt(contextItems.filter(value => value.kind === 'text').length), tableItemCount: BigInt(contextItems.filter(value => value.kind === 'table').length), pictureItemCount: BigInt(contextItems.filter(value => value.kind === 'picture').length)};
    const snapshot = await persistSnapshot(source, db, paper, restricted, new Map()); let text: string; try {text = JSON.stringify(frozenValue(snapshot.id, contextItems), null, 2);} catch {throw new AiError('TemporaryUnavailable');} return {snapshotId: snapshot.id, text};
  } catch (cause) {throw String(cause);}
}
export function authorizedPages(scopes: readonly (readonly [string, number | null])[]): AuthorizedPages {
  if (scopes.length === 0 || scopes.length > 256) throw new AiError('InvalidInput', '需要明确授权的 PDF 或页面范围'); const allowed: AuthorizedPages = new Map();
  for (const [id, page] of scopes) {if (allowed.has(id)) {if (page === null) allowed.set(id, null); else allowed.get(id)?.add(page);} else allowed.set(id, page === null ? null : new Set([page]));} return allowed;
}
export function restrictItems(items: readonly PaperAiReadingContextItem[], allowed: AuthorizedPages): PaperAiReadingContextItem[] {return items.filter(value => withinScope(value, allowed)).map(value => ({...value, id: `${value.parseRunId}:${value.id}`}));}
export function frozenValue(snapshot: string, items: readonly PaperAiReadingContextItem[]): unknown {return {kind: 'frozen_structured_evidence_v1', snapshotId: snapshot, items: items.map(value => ({evidenceItemId: value.id, attachmentId: value.attachmentId, attachmentSha256: value.contentSha256, parseRunId: value.parseRunId, rawRef: value.rawRef, pageIndex: value.pageIndex, regions: value.regions, kind: value.kind, quoteExact: value.text ?? (value.tableJson === null ? value.label ?? '' : JSON.stringify(value.tableJson))}))};}
export function withinScope(item: PaperAiReadingContextItem, allowed: AuthorizedPages): boolean {if (!allowed.has(item.attachmentId)) return false; const pages = allowed.get(item.attachmentId); if (pages === null) return true; const positions = new Set(item.pageIndex === null ? [] : [item.pageIndex]); for (const region of item.regions) positions.add(region.pageIndex); return positions.size > 0 && [...positions].every(page => pages!.has(page));}
