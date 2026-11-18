/** Source-only language-lifetime binding for the exact original Arc::downgrade/drop assertions.
 * No Node implementation or GC-based substitute is supplied in this source transfer pass. */
import type {Database} from '../../../../src/data-interface/database.mts'; import type {AppStore} from '../../../../src/storage/app-store.mts'; import type {AgentSessionService} from '../../../../src/agent/service.mts'; import type {SqliteSubmissionStore} from '../../../../src/agent/repository/submissions.mts'; import type {Transport} from './fixture.mts';
export interface WeakDatabaseOwner {upgrade(): Database | null;}
export type OriginalOwnerReference = Database | AppStore | AgentSessionService | SqliteSubmissionStore | Transport;
export interface OriginalArcBinding {weakDatabaseOwner(database: Database): WeakDatabaseOwner; releaseOriginalReferences(owners: readonly OriginalOwnerReference[]): Promise<void>;}
