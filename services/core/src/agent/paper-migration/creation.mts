// Original paper_migration/creation.rs, c54f796: a stable phase distinct from the compound claim.
import type {CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import {uuidV5} from '../../data-interface/operation-identity.mts';
import type {SqliteConversationCatalog} from '../repository/catalog.mts';
import {RenameCommandError} from '../catalog-commands.mts';
import {Error} from './error.mts';
export function intent(id: string, paperId: string): CreateBoundConversation {return {operation_id: uuidV5(id, Buffer.from('agent.paper_migration.create_bound:v1')), id, binding: {kind: 'paper', resourceId: paperId}};}
export async function apply(catalog: SqliteConversationCatalog, id: string, paperId: string): Promise<void> {try {await catalog.createBound(intent(id, paperId));} catch (cause) {throw new Error('Mutation', RenameCommandError.from(cause));}}
