// Migration 238 removed the foreign keys from three Agent tables to a record of
// another owner. Each owner keeps the two former rules in the caller's
// transaction: a record that is still referred to is not deleted, and rows that
// exist only for it go with it.
import type {Connection} from '../../storage/connection.mts';
import * as changeSets from './change-sets.mts';
import * as gitWorkspaces from './git-workspaces.mts';
import * as instructionTrust from './instruction-trust.mts';

/** A Core owner of rows that refer to a record another owner deletes. Both calls
 * run in the caller's transaction; a failed statement throws the owner's own
 * fixed error. */
export interface ReferenceKeeper {
  /** What the owner's rows are, named in the refusal shown to the user. */
  readonly reason: string;
  /** Whether rows of the owner still refer to the record. */
  refersTo(db: Connection, id: string): Promise<boolean>;
  /** Removes the rows of the owner that exist only for the record. */
  removeFor(db: Connection, id: string): Promise<void>;
}
const nothing = async (): Promise<undefined> => undefined;
const never = async (): Promise<boolean> => false;
/** Every Core owner of rows that refer to such a record. The registry is read
 * when a record is deleted, not when this module is loaded. */
export const coreReferenceKeepers: readonly ReferenceKeeper[] = [
  {reason: 'Agent 变更集', refersTo: (db, id) => changeSets.refersTo(db, id), removeFor: nothing},
  {reason: 'Git 工作区', refersTo: (db, id) => gitWorkspaces.refersTo(db, id), removeFor: nothing},
  {reason: 'Agent 指令信任', refersTo: never, removeFor: (db, id) => instructionTrust.removeIn(db, id)},
];
