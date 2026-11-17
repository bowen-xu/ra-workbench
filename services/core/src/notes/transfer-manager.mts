// Original core/notes/transfer_manager.rs. Shared atomics preserve clone/cancel ownership.
import {NotesError} from './error.mts';
export class NoteTransferManager {
  constructor(private readonly state = new Int32Array(new SharedArrayBuffer(8))) {}
  clone(): NoteTransferManager {return new NoteTransferManager(this.state);}
  begin(): void {
    if (Atomics.compareExchange(this.state, 0, 0, 1) !== 0) throw new NotesError('TransferBusy');
    Atomics.store(this.state, 1, 0);
  }
  finish(): void {Atomics.store(this.state, 1, 0); Atomics.store(this.state, 0, 0);}
  cancel(): boolean {if (Atomics.load(this.state, 0) === 0) return false; Atomics.store(this.state, 1, 1); return true;}
  checkCancelled(): void {if (Atomics.load(this.state, 1) !== 0) throw new NotesError('OperationCancelled');}
}
