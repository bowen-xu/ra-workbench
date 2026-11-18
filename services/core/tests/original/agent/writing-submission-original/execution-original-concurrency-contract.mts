/** Original tokio::select! physical waiter ownership only. Actual task/model/SQL bodies stay in source tests. */
import type {Notify} from '../../runtime-plugins/writing-projects/concurrency-original-contract.mts';
export type SelectNotifyOrCompletion = <T>(notify: Notify, completion: () => Promise<T>) => Promise<{readonly kind: 'notified'} | {readonly kind: 'completed'; readonly completion: T}>;
// execution-original-concurrency-node.mts must bind this type with real loser-waiter disposal; no fake result or detached loser callback.
