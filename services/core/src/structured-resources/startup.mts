// Original startup.rs. Renderer preferences join the metadata-only legacy scan before authoring opens.
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {ExplicitReadingEvidence} from '../ai/structured-resource-validation/explicit.mts';
import type {WritingResourceSource} from '../agent/writing-resources.mts';
import {ResourceSerde} from '../agent/context-session/sources.mts';
import {importLegacyIn, type ConfigurationStateObservation} from '../agent/context-session/configuration.mts';
import type {InventoryAnswers} from '../agent/context-session/inventory-questions.mts';
import {OwnedTransaction} from '../hbs-storage/boundary.mts';
import {Error} from './index.mts';
import type {LegacyPresentation, StartupImportDraft, StartupImportResult} from './model.mts';
import * as legacy from './legacy.mts';
import * as legacyGuard from './legacy-guard.mts';
import {SQL} from './original-sql.mts';
import {query, required, optional, text, integer, boolean} from './sql-values.mts';
import {array, field, sorted} from './json-values.mts';
export function importStartup(reading: PaperReadingSource | null, db: Connection, input: StartupImportDraft, writing: WritingResourceSource | null, inventories?: readonly (InventoryAnswers | undefined)[], observations?: readonly (ConfigurationStateObservation | undefined)[]): Promise<StartupImportResult> {return importStartupWithEvidence(reading, db, input, writing, inventories, observations);}
export async function importStartupWithEvidence(reading: ExplicitReadingEvidence | null, db: Connection, input: StartupImportDraft, writing: WritingResourceSource | null, inventories?: readonly (InventoryAnswers | undefined)[], observations?: readonly (ConfigurationStateObservation | undefined)[]): Promise<StartupImportResult> {
  const preferences = new Map<string, LegacyPresentation>(); for (const preference of input.presentations) {if (preferences.has(preference.paperId)) throw new Error('Invalid', '启动迁移包含重复的文献展示偏好'); preferences.set(preference.paperId, preference.presentation);}
  const before = await globalCount(db); let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw Error.fromDatabase(cause);}
  try {await legacy.importCatalog(db, input.catalog); try {await tx.commit();} catch (cause) {throw Error.fromDatabase(cause);}} finally {await tx[Symbol.asyncDispose]();}
  const importedTemplateCount = BigInt.asUintN(64, await globalCount(db) - before), candidates = await query(db, SQL['startup.rs']![0]!, [], row => text(row, 0)), papers = new Set<string>();
  for (const paper of candidates) if (preferences.has(paper) || await legacyGuard.hasLegacyData(db, paper)) papers.add(paper);
  let importedPaperCount = 0n; const readyPapers: string[] = [], deferredPaperIds: string[] = [];
  for (const paper of sorted(papers)) {
    const wasImported = await legacy.imported(db, `paper:${paper}`); if (wasImported) {readyPapers.push(paper); continue;}
    if (reading === null) {deferredPaperIds.push(paper); continue;}
    const presentation = preferences.get(paper) ?? null; preferences.delete(paper); await legacy.importLegacyWithEvidence(reading, db, {requestId: `startup:${paper}`, catalog: null, paperId: paper, presentation});
    if (!wasImported) importedPaperCount++; readyPapers.push(paper);
  }
  let importedContextCount = 0n; const deferredContextIds: string[] = [];
  for (const [index, context] of input.contexts.entries()) {
    const before = await optional(db, SQL['startup.rs']![1]!, [context.conversationId], row => integer(row, 0));
    const observed = observations?.[index];
    if (before === null && writing === null && needsWritingOwner(context.state, observed?.ownership?.providedKinds) && await required(db, SQL['startup.rs']![2]!, [context.conversationId], row => boolean(row, 0))) {deferredContextIds.push(context.conversationId); continue;}
    try {await importLegacyIn(db, context.conversationId, context.state, writing, observed?.inventories ?? inventories?.[index], observed);} catch (cause) {throw new Error('Invalid', `对话上下文偏好迁移失败：${cause instanceof globalThis.Error ? cause.message : String(cause)}`);}
    if (before === null && await required(db, SQL['startup.rs']![3]!, [context.conversationId], row => boolean(row, 0))) importedContextCount++;
  }
  return {paperIds: readyPapers, importedPaperCount, importedTemplateCount, importedContextCount, deferredPaperIds, deferredContextIds};
}
function needsWritingOwner(state: JsonValue, providedKinds?: ReadonlySet<string>): boolean {const groupKind = 'manuscript'; return !(providedKinds?.has(groupKind) ?? false) && ['persistent', 'temporary'].some(key => (array(field(state, key)) ?? []).some(selection => {try {const resource = ResourceSerde.decode(encodeCanonicalJsonValue(field(selection, 'resource'))); return resource.kind === groupKind || resource.kind === 'manuscriptFile';} catch {return false;}}));}
function globalCount(db: Connection): Promise<bigint> {return required(db, SQL['startup.rs']![4]!, [], row => integer(row, 0));}
