// Node binding of the original test JoinHandle observation. Core keeps the work.
import {setImmediate} from 'node:timers/promises';
import {waitOwned} from '../../../src/runtime-plugins/native/owned-task.mts';

class WaiterCancelled extends Error {}
export function createServiceConcurrency() {
  return {
    spawn<T>(action:(signal:AbortSignal)=>Promise<T>) {
      const controller=new AbortController();
      const running=Promise.resolve().then(()=>action(controller.signal));
      running.catch(()=>undefined);
      return {
        abort(){controller.abort(new WaiterCancelled('original test waiter cancelled'));},
        join(){return waitOwned(running,controller.signal);},
      };
    },
    isCancelled(cause:unknown){return cause instanceof WaiterCancelled;},
    yieldNow(){return setImmediate();},
  };
}
