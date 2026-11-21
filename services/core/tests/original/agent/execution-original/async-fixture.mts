// Node bindings for the Notify, pending future and retained task used by original execution cases.
import {Notify} from '../cancellation-source-child-original/notify.mts';
import {pending} from '../cancellation-source-child-original/cancellation-fixture.mts';
import {timeout} from '../process-original/fixture.mts';
import {OwnedTask} from '../../../../src/runtime-plugins/native/owned-task.mts';
export const concurrency={
  notify:()=>new Notify(),pending:<T,>(signal?:AbortSignal):Promise<T>=>pending(signal),timeout,
  spawn<T>(action:()=>Promise<T>){const task=new OwnedTask(action);return{join:()=>task.take()};},
};
