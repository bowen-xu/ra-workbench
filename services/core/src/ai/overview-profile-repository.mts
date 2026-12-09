// Original core/ai/overview_profile_repository.rs.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiReadingProfileRefSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {Connection} from '../storage/connection.mts';
import type {AiOverviewProfileContext, AiReadingProfileRef} from './model.mts';
import {OVERVIEW_FIELDS} from './candidate-schema.mts';
import * as paperTemplate from './paper-template.mts';
import {AiError} from './error.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
const references = defineSerde<readonly AiReadingProfileRef[]>({kind: 'array', item: {kind: 'ref', resolve: () => AiReadingProfileRefSerde.shape}});
const strings = defineSerde<readonly string[]>({kind: 'array', item: {kind: 'string'}});
const decode = <T,>(serde: {decode(bytes: Uint8Array): T}, value: string, message: string): T => {try {return serde.decode(new TextEncoder().encode(value));} catch {throw new AiError('InvalidInput', message);}};
export async function loadOverviewProfile(connection: Connection, runId: string): Promise<AiOverviewProfileContext | null> {
  const template = await paperTemplate.loadRun(connection, runId); if (template !== null) return template;
  const row = await connection.get(`select paper_id, selection_revision, profile_refs_json, field_kinds_json
             from ai_overview_profile_runs where run_id = ?1`, [runId]) as SqlRow | undefined; if (row === undefined) return null;
  const profileRefs = decode(references, text(row, 'profile_refs_json'), 'AI 阅读画像记录已损坏'), fieldKinds = decode(strings, text(row, 'field_kinds_json'), 'AI 阅读画像字段记录已损坏'); validateContext(profileRefs, fieldKinds);
  return {paperTemplate: null, paperId: text(row, 'paper_id'), selectionRevision: integer(row, 'selection_revision'), profileRefs, fieldKinds};
}
function validateContext(profileRefs: readonly AiReadingProfileRef[], fieldKinds: readonly string[]): void {
  const uniqueRefs = new Set(profileRefs.map(reference => `${reference.profileId}\0${reference.profileVersion}`)), uniqueFields = new Set(fieldKinds);
  if (profileRefs.length === 0 || profileRefs.length > 3 || uniqueRefs.size !== profileRefs.length || fieldKinds.length === 0 || fieldKinds.length > OVERVIEW_FIELDS.length || uniqueFields.size !== fieldKinds.length || fieldKinds.some(field => !OVERVIEW_FIELDS.includes(field))) throw new AiError('InvalidInput', 'AI 阅读画像上下文无效');
}
