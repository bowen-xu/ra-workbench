/** One owned asynchronous action, with an actual completion observation after one Node turn. */
import {setImmediate} from 'node:timers/promises';
import type {OwnedFuture, Poll} from './workspace-future-original-contract.mts';

export function ownFuture<T>(body: () => Promise<T>): OwnedFuture<T> {
  const pending = Promise.resolve().then(body);
  let result: Poll<T> = {kind: 'Pending'};
  let failure: {cause: unknown} | undefined;
  pending.then(value => {result = {kind: 'Ready', value};}, cause => {failure = {cause};});
  return {
    async pollOnce() {await setImmediate(); if (failure) throw failure.cause; return result;},
    join: () => pending,
  };
}
