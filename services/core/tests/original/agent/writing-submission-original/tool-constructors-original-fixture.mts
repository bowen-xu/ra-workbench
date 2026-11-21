/** Original child test modules construct these private Rust structs directly.
 * Invoke the same constructors here without widening production visibility or
 * replacing their validation, storage or authorization behavior.
 */
import {CompileTools} from '../../../../src/agent/writing-submission/tools/compile.mts';
import {PatchTools} from '../../../../src/agent/writing-submission/tools/patch.mts';
import type {AppStore} from '../../../../src/storage/app-store.mts';
import type {WritingSubmissionReceipt} from '../../../../src/agent/writing-submission.mts';
import type {Resource} from '../../../../src/agent/context-session/sources.mts';

export function compileTools(store: AppStore, conversation: string, manuscript: string): CompileTools {
  const value: unknown = Reflect.construct(CompileTools, [store, conversation, manuscript]);
  if (!(value instanceof CompileTools)) throw new TypeError('original compile tool constructor identity');
  return value;
}

export function patchTools(store: AppStore, receipt: WritingSubmissionReceipt, snapshot: string,
  paths: Set<string> | null, scope: Resource | null): PatchTools {
  const value: unknown = Reflect.construct(PatchTools, [store, receipt, snapshot, paths, scope]);
  if (!(value instanceof PatchTools)) throw new TypeError('original patch tool constructor identity');
  return value;
}
