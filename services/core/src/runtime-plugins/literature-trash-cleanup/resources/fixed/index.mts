// Original resources/fixed/mod.rs; concatenate original source-order tables unchanged.
import {SPECS as part0} from './part-0.mts';
import {SPECS as part1} from './part-1.mts';
import {SPECS as part2} from './part-2.mts';
import {SPECS as part3} from './part-3.mts';
import {SPECS as part4} from './part-4.mts';
import {SPECS as part5} from './part-5.mts';
export interface WriteSpec {readonly name: string; readonly sha256: string; readonly arguments: number; readonly post: boolean; readonly parentIndex: number | null}
export function* specs(): Iterable<WriteSpec> {yield* part0; yield* part1; yield* part2; yield* part3; yield* part4; yield* part5; yield* OWNERS;}
/** Not an original table. Browser capture rows keep their record when the item or attachment they name is
 * removed; Core migration 241 removed the schema's set-null rules, so the purge detaches them itself. */
const OWNERS = [{name: "detach-browser_capture_items-item_id", sha256: "7e654566b2faf8498f340a60ab9292bc0c918bd6ea471231eb109f39c413063d", arguments: 1, post: true, parentIndex: null}, {name: "detach-browser_capture_attachments-item_id", sha256: "dbf2fd76abac1a7348b6c38267cbf011eec43fa0325739a7b3c7f04ce5686e19", arguments: 1, post: true, parentIndex: null}, {name: "detach-browser_capture_attachments-attachment_id", sha256: "b97886bfce4c7901e72f8cd0302f792c1ec5dc923b8ae9928d484ef4b63fbb1e", arguments: 1, post: true, parentIndex: null}] as const;
