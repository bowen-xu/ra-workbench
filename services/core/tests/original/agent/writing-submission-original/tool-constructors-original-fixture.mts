/** Original child test modules construct these private Rust structs directly.
 * Invoke the same constructors here without widening production visibility or
 * replacing their validation, storage or authorization behavior.
 */
import {PatchTools} from '../../../../src/agent/writing-submission/tools/patch.mts';
import type {WritingSubmissionReceipt} from '../../../../src/agent/writing-submission.mts';
import type {Resource} from '../../../../src/agent/context-session/sources.mts';

export function patchTools(store: import('../../../../src/storage/app-store.mts').AppStore, receipt: WritingSubmissionReceipt, snapshot: string,
  paths: Set<string> | null, scope: Resource | null): PatchTools {
  const value: unknown = Reflect.construct(PatchTools, [store, receipt, snapshot, paths, scope]);
  if (!(value instanceof PatchTools)) throw new TypeError('original patch tool constructor identity');
  return value;
}
