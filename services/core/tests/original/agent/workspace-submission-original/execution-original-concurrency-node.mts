/** The original two-branch select drops both observation futures on exit.
 * Completion observes the retained task; stopping this wait never stops its owner. */
import type {SelectNotifyOrCompletion} from './execution-original-concurrency-contract.mts';
export const selectNotifyOrCompletion:SelectNotifyOrCompletion=async (notify, completion, outer) => {
  outer?.throwIfAborted();
  const controller=new AbortController();
  const signal=outer===undefined?controller.signal:AbortSignal.any([outer,controller.signal]);
  const notified=Promise.resolve().then(()=>notify.notified(signal));
  const completed=Promise.resolve().then(()=>completion(signal));
  try {
    return await Promise.race([
      notified.then(()=>({kind:'notified'} as const)),
      completed.then(value=>({kind:'completed',completion:value} as const)),
    ]);
  } finally {
    controller.abort(new Error('original select observation disposed'));
    await Promise.allSettled([notified,completed]);
  }
};
