// Original core/ai/portrait_conversations.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import {insertExistingIn, type Binding} from '../agent/repository/legacy-ai-runs.mts';
import type {PaperGenerationSource} from './paper-generation-admission.mts';
export async function insertBinding(source: PaperGenerationSource, tx: Connection, runId: string, paperId: string, conversationCandidate: string, requestId: string): Promise<Binding> {const conversation = await source(tx, paperId, conversationCandidate); return insertExistingIn(tx, runId, 'paper_profile_classification', conversation, requestId);}
