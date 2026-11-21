/** Original std::sync mpsc/Arc and Tokio primitives only; actual Core closures stay in the tests. */
import type {SaveTaskPlatform} from './save-original-task-contract.mts';
export interface ServiceLifecyclePlatform extends SaveTaskPlatform {strongCount(owner: object): number; readonly debugAssertions: boolean; notify(): {notifyOne(): void; notified(): Promise<void>};}
export interface SqlReadContext {readonly action: {readonly kind: string; readonly tableName?: string};}
