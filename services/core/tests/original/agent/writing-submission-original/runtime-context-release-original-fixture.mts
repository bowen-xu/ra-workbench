/** Original context/queued cancellation Lease Drop body, one shared test owner. */
import {AtomicBoolean} from './prepare-model-retention-original-contract.mts';
export {AtomicBoolean};
export class ReleaseLease implements AsyncDisposable {constructor(readonly released: AtomicBoolean) {} async [Symbol.asyncDispose](): Promise<void> {this.released.store(true);}}
