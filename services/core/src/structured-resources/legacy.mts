// Original legacy.rs. One-time import preserves all legacy candidate revisions and verbatim human reading bodies.
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/binary-serde';
import type {Connection} from '../storage/connection.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {ExplicitReadingEvidence} from '../ai/structured-resource-validation/explicit.mts';
import {OwnedTransaction} from '../hbs-storage/boundary.mts';
import {Error, decode, encode, hash} from './index.mts';
import type {LegacyImportDraft, LegacyPresentation, Resource} from './model.mts';
import * as repository from './repository.mts';
import * as content from './content.mts';
import * as profiles from './legacy-profiles.mts';
import * as legacyGuard from './legacy-guard.mts';
import * as retention from './retention.mts';
import * as provenance from './provenance.mts';
import * as templateImport from './legacy/template-import.mts';
import * as quotes from './legacy/quotes.mts';
import {SQL} from './original-sql.mts';
import {required, optional, query, execute, text, optionalText, integer, boolean} from './sql-values.mts';
import {array, field, object, sorted, string} from './json-values.mts';
const GENERIC = ['research_question', 'approach', 'key_result', 'conclusion', 'limitation', 'open_question'];
export interface Candidate {id: string; kind: string; payload: JsonValue; state: string; bundle: string;}
export function importLegacy(reading: PaperReadingSource, db: Connection, input: LegacyImportDraft): Promise<Resource[]> {return importLegacyWithEvidence(reading, db, input);}
export async function importLegacyWithEvidence(reading: ExplicitReadingEvidence, db: Connection, input: LegacyImportDraft): Promise<Resource[]> {
  let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw Error.fromDatabase(cause);}
  try {await importCatalog(db, input.catalog); if (input.paperId !== null) {await repository.ensurePaperResources(db, input.paperId); const key = `paper:${input.paperId}`; if (!await imported(db, key)) {await legacyGuard.requireUntouched(db, input.paperId); await importPaper(reading, db, input.paperId, input.presentation); await mark(db, key);}} try {await tx.commit();} catch (cause) {throw Error.fromDatabase(cause);}} finally {await tx[Symbol.asyncDispose]();}
  return repository.list(db, input.paperId);
}
export async function importCatalog(db: Connection, catalog: JsonOption): Promise<void> {
  await profiles.importAll(db); if (catalog === null) return; const templates = array(field(catalog.some, 'templates')); if (templates === null) throw new Error('Invalid', '旧模板目录格式无效');
  for (const template of templates) {const id = string(field(template, 'id')); if (id === null) throw new Error('Invalid', '旧模板缺少身份'); await importedTemplate(db, `catalog:${id}`, string(field(template, 'label')) ?? '迁移模板', field(template, 'fields'));}
}
export function imported(db: Connection, key: string): Promise<boolean> {return required(db, SQL['legacy.rs']![0]!, [key], row => boolean(row, 0));}
export async function mark(db: Connection, key: string): Promise<void> {await execute(db, SQL['legacy.rs']![1]!, [key]);}
export async function importedTemplate(db: Connection, key: string, name: string, fields_: JsonValue): Promise<Resource> {
  const legacy = `template:${key}`, prior = await optional(db, SQL['legacy.rs']![2]!, [legacy], row => text(row, 0)); if (prior !== null) return repository.get(db, prior);
  const values = array(fields_); if (values === null) throw new Error('Invalid', '旧模板字段无效'); const fields = structuredClone(values); for (const field_ of fields) {const row = object(field_); if (row !== null) delete row.claimIds;}
  const value = {kind: 'reading_template_v1', schemaVersion: 1n, name, fields}, fingerprint = hash(encode(value)), existing = await optional(db, SQL['legacy.rs']![3]!, [`template-content:${fingerprint}`], row => text(row, 0));
  if (existing !== null) {await execute(db, SQL['legacy.rs']![4]!, [legacy, existing, encode(value)]); return repository.get(db, existing);}
  const id = randomUUID(); await execute(db, SQL['legacy.rs']![5]!, [id, name]); const resource = await repository.get(db, id); resource.content = {some: structuredClone(value)}; resource.reviewBaseline = {some: structuredClone(value)}; resource.revision = 1n; await repository.persistRevision(db, resource, 'migration', null, []);
  for (const key of [legacy, `template-content:${fingerprint}`]) await execute(db, SQL['legacy.rs']![6]!, [key, id, encode(value)]); return resource;
}
async function importPaper(reading: ExplicitReadingEvidence, db: Connection, paper: string, presentation: LegacyPresentation | null): Promise<void> {
  const candidates = (await query(db, SQL['legacy.rs']![7]!, [paper], row => ({id: text(row, 0), kind: text(row, 2), raw: text(row, 3), state: text(row, 4), bundle: text(row, 5)}))).map(row => ({id: row.id, kind: row.kind, payload: decode(row.raw), state: row.state, bundle: row.bundle}));
  for (const candidate of candidates) {const resource = await repository.findByPaper(db, paper, candidate.kind === 'paper_portrait_v1' ? 'portrait' : 'structuredReading'); await execute(db, SQL['legacy.rs']![8]!, [candidate.id, resource.id]);}
  const adopted = await optional(db, SQL['legacy.rs']![9]!, [paper], row => text(row, 0)), portrait = candidates.find(candidate => candidate.id === adopted) ?? candidates.find(candidate => candidate.kind === 'paper_portrait_v1' && candidate.state !== 'rejected') ?? null, latest = candidates.find(candidate => candidate.kind === 'paper_overview_unit_v1' && candidate.state !== 'rejected') ?? null;
  const template = await templateImport.formal(db, paper, candidates, presentation, latest);
  if (portrait !== null) {const resource = await repository.findByPaper(db, paper, 'portrait'); if (resource.revision === 0n) {resource.content = {some: structuredClone(portrait.payload)}; resource.revision = 1n; if (portrait.state.startsWith('accepted_')) {resource.reviewBaseline = structuredClone(resource.content); resource.reviewedFieldIds = [...content.fields(resource.content).keys()];} resource.templateRef = template === null ? null : {resourceId: template.id, revision: template.revision}; await repository.persistRevision(db, resource, 'migration', portrait.bundle, []);}}
  const resource = await repository.findByPaper(db, paper, 'structuredReading'); if (resource.revision > 0n) return;
  const payload = latest === null ? {kind: 'paper_overview_unit_v1', schemaVersion: 1n, profileId: 'generic_overview_v1', fields: GENERIC.map(field => ({field, status: 'not_found', statements: []}))} : structuredClone(latest.payload); let fields: JsonValue[];
  if (presentation !== null) {fields = []; for (const selected of presentation.fields) {const candidate = candidates.find(candidate => candidate.id === selected.candidateId), value = (array(field(candidate?.payload, 'fields')) ?? []).find(value => field(value, 'field') === selected.fieldId); if (value !== undefined) fields.push(structuredClone(value));}}
  else fields = structuredClone(array(field(payload, 'fields')) ?? []);
  const fieldSources = new Map<string, string[]>();
  for (const field_ of fields) {const id = string(field(field_, 'field')) ?? '', selection = presentation?.fields.find(selected => selected.fieldId === id), candidate = (selection === undefined ? undefined : candidates.find(candidate => candidate.id === selection.candidateId)) ?? latest; if (candidate !== null && candidate !== undefined) fieldSources.set(id, [candidate.bundle]);}
  const units = await query(db, SQL['legacy.rs']![10]!, [paper], row => [text(row, 0), text(row, 1), text(row, 2), integer(row, 3), optionalText(row, 4)] as const); let hasBody = latest !== null && fields.length !== 0;
  for (const [id, body, kind, revision, selectedField] of units) {
    await execute(db, SQL['legacy.rs']![11]!, [`reading-unit:${id}`, revision, resource.id, encode({id, body, unitKind: kind, revision})]); if (presentation?.hiddenUnitIds.includes(id)) continue; hasBody = true;
    const fieldId = selectedField ?? kind, target = fields.findIndex(value => field(value, 'field') === fieldId), anchors = await query(db, SQL['legacy.rs']![12]!, [id], row => [text(row, 0), text(row, 1)] as const), statement: Record<string, JsonValue> = {id: `legacy-${id}`, text: body, epistemicRole: 'working_note', evidenceItemIds: anchors.map(([id]) => id)};
    if (anchors.length !== 0) {statement.evidenceQuotes = anchors.map(([evidenceItemId, quote]) => ({evidenceItemId, quote})); fieldSources.set(fieldId, anchors.map(([id]) => `anchor:${id}`));}
    else if (target >= 0) {const old = array(field(fields[target], 'statements')); if (old !== null) {statement.evidenceItemIds = old.flatMap(statement => structuredClone(array(field(statement, 'evidenceItemIds')) ?? [])); const quotes = old.flatMap(statement => structuredClone(array(field(statement, 'evidenceQuotes')) ?? [])); if (quotes.length !== 0) statement.evidenceQuotes = quotes;}}
    if (target >= 0) {const row = object(fields[target]); if (row === null) throw new globalThis.Error('original legacy field must be an object'); row.statements = [statement]; row.status = 'filled';} else fields.push({field: fieldId, status: 'filled', statements: [statement]});
    if (await required(db, SQL['legacy.rs']![13]!, [id, revision], row => boolean(row, 0))) resource.reviewedFieldIds.push(fieldId);
  }
  if (hasBody) {
    const value = object(payload); if (value === null) throw new globalThis.Error('original legacy overview payload must be an object');
    if (template === null && field(payload, 'profileId') === 'generic_overview_v1') {
      const byId = new Map(fields.map(value => [string(field(value, 'field')) ?? '', value])); fields = GENERIC.map(id => {const value = byId.get(id) ?? {field: id, status: 'not_found', statements: []}; byId.delete(id); return value;});
      const retained = structuredClone(array(field(payload, 'retainedFields')) ?? []); for (const id of sorted(byId.keys())) retained.push(byId.get(id)!); if (retained.length !== 0) value.retainedFields = retained;
    }
    value.fields = fields; disambiguateStatementIds(payload); resource.content = {some: payload}; resource.revision = 1n;
    if (template !== null) resource.content = {some: await quotes.fill(reading, db, paper, resource.content.some, fieldSources)};
    resource.reviewedFieldIds = retention.remapKeys(resource, resource.reviewedFieldIds); if (resource.reviewedFieldIds.length !== 0) resource.reviewBaseline = content.replaceFields(null, resource.content, resource.reviewedFieldIds, true);
    resource.templateRef = template === null ? null : {resourceId: template.id, revision: template.revision}; if (template !== null) retention.reframe(resource, template);
    await repository.persistRevision(db, resource, 'migration', latest?.bundle ?? null, []);
    for (const id of sorted(fieldSources.keys())) await provenance.setFieldSources(db, resource.id, resource.revision, retention.remapKeys(resource, [id])[0]!, fieldSources.get(id)!);
  } else if (template !== null) {resource.templateRef = {resourceId: template.id, revision: template.revision}; resource.revision = 1n; await repository.persistRevision(db, resource, 'migration', null, []);}
  if (template === null && portrait !== null) await templateImport.proposal(db, paper, portrait);
}
function disambiguateStatementIds(value: JsonValue): void {
  const counts = new Map<string, number>(); for (const key of ['fields', 'retainedFields']) for (const field_ of array(field(value, key)) ?? []) for (const statement of array(field(field_, 'statements')) ?? []) {const id = string(field(statement, 'id')); if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);}
  for (const key of ['fields', 'retainedFields']) for (const field_ of array(field(value, key)) ?? []) {const fieldId = string(field(field_, 'field')) ?? ''; for (const [index, statement] of (array(field(field_, 'statements')) ?? []).entries()) {const id = string(field(statement, 'id')); if (id !== null && (counts.get(id) ?? 0) > 1) {const row = object(statement); if (row === null) throw new globalThis.Error('original statement must be an object'); row.id = `legacy-${hash(`${key}:${fieldId}:${id}:${index}`)}`;}}}
}
