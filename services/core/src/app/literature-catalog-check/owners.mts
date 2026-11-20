import type {AppStore} from '../../storage/app-store.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';

/** After the caller's Agent/Native shutdown attempts, release the physical SQL/log
 * pair before publishing a fixture marker. A JS object reference is not a lease. */
export async function closeCheckerOwners(store: AppStore, service: LiteratureTraceService): Promise<boolean> {
  await store.sharedAgentConnection().close();
  return service.operationOwnersReleased();
}
