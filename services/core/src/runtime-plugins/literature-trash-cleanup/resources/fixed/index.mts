// Original resources/fixed/mod.rs; concatenate original source-order tables unchanged.
import {SPECS as part0} from './part-0.mts';
import {SPECS as part1} from './part-1.mts';
import {SPECS as part2} from './part-2.mts';
import {SPECS as part3} from './part-3.mts';
import {SPECS as part4} from './part-4.mts';
import {SPECS as part5} from './part-5.mts';
export interface WriteSpec {readonly name: string; readonly sha256: string; readonly arguments: number; readonly post: boolean; readonly parentIndex: number | null}
export function* specs(): Iterable<WriteSpec> {yield* part0; yield* part1; yield* part2; yield* part3; yield* part4; yield* part5;}
