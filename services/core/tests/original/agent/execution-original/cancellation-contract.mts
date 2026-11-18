/** Original Notify::notify_waiters and pending Future are only physical binding requirements.
 * All model/tool/checkpoint/SQL callbacks remain concrete in their source fixtures. */
import type {Concurrency, Notify} from '../../runtime-plugins/writing-projects/concurrency-original-contract.mts'; import {concurrency} from '../../runtime-plugins/writing-projects/concurrency-original-node.mts';
export interface BroadcastNotify extends Notify {notifyWaiters(): void;}
export interface CancellationConcurrency extends Concurrency {notify(): BroadcastNotify; pending<T>(signal?: AbortSignal): Promise<T>;}
export const cancellationConcurrency: CancellationConcurrency = concurrency;
