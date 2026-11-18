// Original resource_tools/writing_runtime.rs: same ordered evaluator and original finite Native reader.
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import {ContextReadMode} from '../../../data-interface/sql-immediate/writing-context-read.mts';
import {Error} from '../index.mts';
import {MaterializationError} from '../sources.mts';
import {contextOutput, type ResourceTools, type ContextResult} from '../resource-tools.mts';
export async function runtimeWritingRead(this: ResourceTools, call: ToolCall): Promise<ToolOutput | null> {
  if (!['research_read_source', 'research_search_sources'].includes(call.name) || this.store.writingResourceSource() !== null || call.arguments?.view === 'structured') return null; const binding = this.store.nativeWritingContext(); if (binding === null) return null; let mode;
  try {const guard = await this.store.connection(); try {const entries = await this.selectedEntries(guard.raw, call), manuscript = entries.some(entry => entry.resource?.kind === 'manuscriptFile'), supported = entries.every(entry => entry.resource === null || ['manuscriptFile', 'note', 'paper', 'structuredObject', 'templateCatalog'].includes(entry.resource.kind)); if (!manuscript || !supported) return null; mode = entries.every(entry => entry.resource?.kind === 'manuscriptFile') ? ContextReadMode.Snapshot : ContextReadMode.CoreProofs;} finally {await guard.close();}} catch {return null;}
  try {const result = await binding.readContext(this.store, this.record.request_id, mode, async (db, reader): Promise<ContextResult> => {
    try {return {ok: true, value: await this.evaluateWith(db, call, async (db, entry) => {if (entry.resource?.kind !== 'manuscriptFile') {try {return await this.read(db, entry);} catch (cause) {throw new MaterializationError('Source', cause);}} let pieces; try {pieces = await reader.currentFile(db, this.store.manuscriptDirectory(), entry.resource.resourceId, entry.resource.path);} catch (cause) {throw new MaterializationError('Writing', cause);} if (pieces.length !== 1) throw new MaterializationError('Source', new Error('SourceUnavailable')); return {...pieces[0], source_id: entry.identity.source_id};})};}
    catch (cause) {if (cause instanceof MaterializationError) {if (cause.kind === 'Writing') throw cause.original; return {ok: false, error: cause.original};} if (cause instanceof Error) return {ok: false, error: cause}; throw cause;}
  }); return contextOutput(result);} catch (cause) {return cause.intoSourceToolOutput(this.record, call);}
}
