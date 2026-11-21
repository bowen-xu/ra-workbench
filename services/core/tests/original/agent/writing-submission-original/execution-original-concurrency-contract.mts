/** Original tokio::select! physical waiter ownership only. Actual task/model/SQL bodies stay in source tests. */
import type {Notify} from '../../runtime-plugins/writing-projects/concurrency-original-contract.mts';
export type SelectNotifyOrCompletion = <T>(notify: Notify, completion: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) => Promise<{readonly kind: 'notified'} | {readonly kind: 'completed'; readonly completion: T}>;
