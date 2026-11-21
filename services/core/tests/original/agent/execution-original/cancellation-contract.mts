/** Original Notify::notify_waiters and pending Future are only physical binding requirements.
 * All model/tool/checkpoint/SQL callbacks remain concrete in their source fixtures. */
import {concurrency} from './async-fixture.mts';
export type BroadcastNotify=ReturnType<typeof concurrency.notify>;
export type CancellationConcurrency=typeof concurrency;
export const cancellationConcurrency:CancellationConcurrency=concurrency;
