// Original paper_migration/archive.rs, c54f796: frozen mapping count and metadata own finalization.
import {toU64} from '@research-assistant/workbench-backend-sdk/integers';
import type {AppStore} from '../../storage/index.mts';
import {uuidV5} from '../../data-interface/operation-identity.mts';
import type {SqliteConversationCatalog} from '../repository/catalog.mts';
import {RenameCommandError} from '../catalog-commands.mts';
import {Error} from './error.mts';
export async function apply(store: AppStore, catalog: SqliteConversationCatalog, conversation: string): Promise<void> {
  let guard; try {guard = await store.connection();} catch {throw new Error('Unavailable');}
  let expected: bigint, status: string;
  try {try {const row = await guard.raw.get(SQL_MAPPING_STATE, [conversation]); if (row === undefined || typeof row.status !== 'string') throw new Error('Corrupt'); expected = toU64(row.expected_event_count); status = row.status;} catch {throw new Error('Corrupt');}} finally {await guard.close();}
  if (status === 'failed') return; if (status !== 'archived') throw new Error('Corrupt');
  try {await catalog.setArchived({operation_id: uuidV5(conversation, Buffer.from('agent.paper_migration.archive:v1')), id: conversation, archived: true, expected_watermark: expected});} catch (cause) {throw new Error('Mutation', RenameCommandError.from(cause));}
}

// Fixed original query bytes, materialized from the corresponding original Rust string literals.
const SQL_MAPPING_STATE = "select m.expected_event_count,l.status from agent_paper_reading_history_migrations m join agent_paper_reading_legacy_sessions l on l.conversation_id=m.conversation_id and l.paper_id=m.paper_id and l.legacy_session_id=m.legacy_session_id where m.conversation_id=?1 and m.status='pending'";
