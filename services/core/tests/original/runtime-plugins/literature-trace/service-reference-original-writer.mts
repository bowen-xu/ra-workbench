import {originalSql, type Authorization} from "../../sqlite-hooks.mts";
/** Complete original WriterGate: hold one actual INSERT prepare; disposal always releases its worker. */
import {tasks, locked, timeout, type Notify} from './service-reference-original-fixture.mts';
import type {Database} from '../../../../src/data-interface/database.mts';
export interface AuthContext {readonly action: {readonly kind: string; readonly tableName?: string; readonly columnName?: string};}
export class WriterGate {
  readonly attempts = new BigUint64Array(new SharedArrayBuffer(8));
  private readonly released = new Int32Array(new SharedArrayBuffer(4));
  private constructor(private readonly enteredSignal: Notify) {}
  static async create(database: Database): Promise<WriterGate> {
    const gate = new WriterGate(tasks.notify()); await locked(database, async db => {originalSql(db).authorizer(async (context: AuthContext): Promise<Authorization> => {if (context.action.kind === "Insert" && context.action.tableName === 'reference_records' && Atomics.add(gate.attempts, 0, 1n) === 0n) {gate.enteredSignal.notifyOne(); while (Atomics.load(gate.released, 0) === 0) await Atomics.waitAsync(gate.released, 0, 0).value;} return 'allow';});}); return gate;
  }
  entered() {return timeout(this.enteredSignal.notified());}
  release(): void {Atomics.store(this.released, 0, 1); Atomics.notify(this.released, 0);}
  [Symbol.dispose](): void {this.release();}
}
