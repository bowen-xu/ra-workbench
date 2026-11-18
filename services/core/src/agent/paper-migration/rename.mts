// Original paper_migration/rename.rs, c54f796: legacy naming yields to a user's newer title.
import {CatalogError, CatalogMutationError, validateRename, type RenameConversation} from '@research-assistant/agent-core/conversation';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import {uuidV5} from '../../data-interface/operation-identity.mts';
import type {SqliteConversationCatalog} from '../repository/catalog.mts';
import {RenameCommandError} from '../catalog-commands.mts';
import {Error} from './error.mts';
export function intent(id: string, title: string): RenameConversation {return {operation_id: uuidV5(id, Buffer.from('agent.paper_migration.rename:v1')), id, expected_title: '新对话', title: rustTrim(title) === '' ? '文献阅读' : rustTrim(title)};}
export async function apply(catalog: SqliteConversationCatalog, id: string, title: string): Promise<void> {
  const command = intent(id, title);
  if (!isNilUuid(command.id) && !isNilUuid(command.operation_id)) try {validateRename(command);} catch (cause) {if (cause instanceof CatalogError && cause.code === 'InvalidInput') return; throw cause;}
  try {await catalog.rename(command);} catch (cause) {if (cause instanceof CatalogMutationError && cause.kind === 'domain' && cause.failure instanceof CatalogError && cause.failure.code === 'Conflict') return; throw new Error('Mutation', RenameCommandError.from(cause));}
}
