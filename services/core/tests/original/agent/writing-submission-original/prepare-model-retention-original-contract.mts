/** Only original thread/channel/UDF primitive extension. The actual settings gate callback remains in the fixture body. */
import type {Connection} from '../../../../src/storage/connection.mts'; import type {Concurrency} from '../../runtime-plugins/writing-projects/concurrency-original-contract.mts';
export interface SqlFunctionArgs {integer(index: number): bigint;}
export type PreparationConcurrency = Omit<Concurrency, 'scalarFunction'> & {scalarFunction(connection: Connection, name: string, arity: number, flags: 'utf8', callback: (arguments_: SqlFunctionArgs) => bigint|Promise<bigint>): void;};

export class AtomicBoolean {private readonly data = new Int32Array(new SharedArrayBuffer(4)); load(): boolean {return Atomics.load(this.data, 0) !== 0;} store(value: boolean): void {Atomics.store(this.data, 0, value ? 1 : 0);}}
