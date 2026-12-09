import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {StorageError} from './error.mts';
export interface Migration {readonly version: number; readonly sql: string; readonly sha256: string; readonly foreignKeysDisabled: boolean;}
interface Definition {version: number; file: string | null; inlineSql: string | null; sha256: string; foreignKeysDisabled: boolean;}
const root = new URL('./migration-definitions/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8')) as {formatVersion: number; revision: string; migrations: Definition[]};
if (manifest.formatVersion !== 1 || manifest.revision !== 'c54f79601cc6bd5fb778b939535a4ef95dd32d70') throw new StorageError('MigrationIntegrity', 'SQL_MIGRATION_MANIFEST_INVALID');
export const LEGACY_MIGRATIONS: readonly Migration[] = await Promise.all(manifest.migrations.map(async definition => {
  const sql = definition.inlineSql ?? await readFile(new URL(definition.file ?? '', root), 'utf8');
  if (createHash('sha256').update(sql).digest('hex') !== definition.sha256) throw new StorageError('MigrationIntegrity', 'SQL_MIGRATION_SOURCE_CHANGED ' + definition.version);
  return {version: definition.version, sql, sha256: definition.sha256, foreignKeysDisabled: definition.foreignKeysDisabled};
}));

const environmentSql = await readFile(new URL('../migration/0233_typescript_data_environment.sql', import.meta.url), 'utf8');
const pluginTablesSql = await readFile(new URL('./migration-definitions/0235_plugin_tables.sql', import.meta.url), 'utf8');
const pluginDataSql = await readFile(new URL('../plugin-data/0236_plugin_data.sql', import.meta.url), 'utf8');
const pluginAdoptionSql = await readFile(new URL('../plugin-data/0237_plugin_data_adoptions.sql', import.meta.url), 'utf8');
const opaqueRecordReferencesSql = await readFile(new URL('./migration-definitions/0238_agent_opaque_record_references.sql', import.meta.url), 'utf8');
const pluginCrossingsSql = await readFile(new URL('./migration-definitions/0239_plugin_data_crossings.sql', import.meta.url), 'utf8');
const pluginOwnedRecordReferencesSql = await readFile(new URL('./migration-definitions/0240_plugin_owned_record_references.sql', import.meta.url), 'utf8');
const coreRecordReferencesSql = await readFile(new URL('./migration-definitions/0241_core_record_references.sql', import.meta.url), 'utf8');
const opaqueCrossPluginReferencesSql = await readFile(new URL('./migration-definitions/0242_opaque_cross_plugin_references.sql', import.meta.url), 'utf8');
const corePublicReadViewsSql = await readFile(new URL('./migration-definitions/0243_core_public_read_views.sql', import.meta.url), 'utf8');
const corePublicRecordViewsSql = await readFile(new URL('./migration-definitions/0244_core_public_record_views.sql', import.meta.url), 'utf8');
const agentConversationBindingKindsSql = await readFile(new URL('./migration-definitions/0245_agent_conversation_binding_kinds.sql', import.meta.url), 'utf8');
const aiRunAndStageKindsSql = await readFile(new URL('./migration-definitions/0246_ai_run_and_stage_kinds.sql', import.meta.url), 'utf8');
const aiScopeItemKindsSql = await readFile(new URL('./migration-definitions/0247_ai_scope_item_kinds.sql', import.meta.url), 'utf8');
const opaqueProjectMembersSql = await readFile(new URL('./migration-definitions/0248_opaque_project_members.sql', import.meta.url), 'utf8');
const aiCandidateKindsSql = await readFile(new URL('./migration-definitions/0249_ai_candidate_kinds.sql', import.meta.url), 'utf8');
const noteCatalogCollationSql = `
-- Rebuild all derived note and writing-catalog keys for the pinned TypeScript
-- DuckDB/ICU projection. Canonical documents and file revisions are unchanged.
update note_page_catalog set
 (catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,
  catalog_source_key,catalog_source_down) = (
    with keys as materialized (
      select ra_note_sort_key_v1(note_page_catalog.title) as title_key,
        ra_note_sort_key_v1(case note_page_catalog.category when 'independent' then '独立笔记' else '附属笔记' end) as category_key,
        ra_note_sort_key_v1(note_page_catalog.source_label) as source_key
    ) select title_key,ra_note_reverse_key_v1(title_key),category_key,ra_note_reverse_key_v1(category_key),
      source_key,ra_note_reverse_key_v1(source_key) from keys
 );
update writing_note_catalog set
 title_key=ra_note_sort_key_v1(title), title_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(title)),
 source_key=ra_note_sort_key_v1(source_label), source_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(source_label)),
 metadata_text=ra_note_fold_v1(title || ' ' || source_label);
update writing_note_catalog_body set folded_text=ra_note_fold_v1(search_text);
update note_catalog_order_state set collation_version='duckdb-wasm-1.32.0/icu-66.1/zh-CN/kn-primary/hex-bytes/v1' where id=1;
`;
export const MIGRATIONS: readonly Migration[] = [...LEGACY_MIGRATIONS, {version: 233, sql: environmentSql,
  sha256: createHash('sha256').update(environmentSql).digest('hex'), foreignKeysDisabled: false},
  {version: 234, sql: noteCatalogCollationSql, sha256: createHash('sha256').update(noteCatalogCollationSql).digest('hex'), foreignKeysDisabled: false},
  {version: 235, sql: pluginTablesSql, sha256: createHash('sha256').update(pluginTablesSql).digest('hex'), foreignKeysDisabled: false},
  {version: 236, sql: pluginDataSql, sha256: createHash('sha256').update(pluginDataSql).digest('hex'), foreignKeysDisabled: false},
  {version: 237, sql: pluginAdoptionSql, sha256: createHash('sha256').update(pluginAdoptionSql).digest('hex'), foreignKeysDisabled: false},
  {version: 238, sql: opaqueRecordReferencesSql, sha256: createHash('sha256').update(opaqueRecordReferencesSql).digest('hex'), foreignKeysDisabled: true},
  {version: 239, sql: pluginCrossingsSql, sha256: createHash('sha256').update(pluginCrossingsSql).digest('hex'), foreignKeysDisabled: false},
  {version: 240, sql: pluginOwnedRecordReferencesSql, sha256: createHash('sha256').update(pluginOwnedRecordReferencesSql).digest('hex'), foreignKeysDisabled: true},
  {version: 241, sql: coreRecordReferencesSql, sha256: createHash('sha256').update(coreRecordReferencesSql).digest('hex'), foreignKeysDisabled: true},
  {version: 242, sql: opaqueCrossPluginReferencesSql, sha256: createHash('sha256').update(opaqueCrossPluginReferencesSql).digest('hex'), foreignKeysDisabled: true},
  {version: 243, sql: corePublicReadViewsSql, sha256: createHash('sha256').update(corePublicReadViewsSql).digest('hex'), foreignKeysDisabled: false},
  {version: 244, sql: corePublicRecordViewsSql, sha256: createHash('sha256').update(corePublicRecordViewsSql).digest('hex'), foreignKeysDisabled: false},
  {version: 245, sql: agentConversationBindingKindsSql, sha256: createHash('sha256').update(agentConversationBindingKindsSql).digest('hex'), foreignKeysDisabled: true},
  {version: 246, sql: aiRunAndStageKindsSql, sha256: createHash('sha256').update(aiRunAndStageKindsSql).digest('hex'), foreignKeysDisabled: true},
  {version: 247, sql: aiScopeItemKindsSql, sha256: createHash('sha256').update(aiScopeItemKindsSql).digest('hex'), foreignKeysDisabled: true},
  {version: 248, sql: opaqueProjectMembersSql, sha256: createHash('sha256').update(opaqueProjectMembersSql).digest('hex'), foreignKeysDisabled: true},
  {version: 249, sql: aiCandidateKindsSql, sha256: createHash('sha256').update(aiCandidateKindsSql).digest('hex'), foreignKeysDisabled: true}];
export const MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED = MIGRATIONS.filter(value => value.foreignKeysDisabled).map(value => value.version);
