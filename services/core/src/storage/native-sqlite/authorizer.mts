import {isMainThread} from 'node:worker_threads';
import type {Authorization, AuthorizerContext} from './types.mts';
import {sqlObservations, type SqlObservation} from '../sql-authorizer.mts';

export function authorizer(rules: readonly SqlObservation[]): (context: AuthorizerContext) => Authorization {
  const checked = sqlObservations(rules);
  if (isMainThread && checked.some(rule => rule.gate !== undefined)) throw new Error('SQLITE_BLOCKING_AUTHORIZER_REQUIRES_WORKER');
  return context => {
    let decision: Authorization = 'allow';
    for (const rule of checked) {
      if ((rule.action !== undefined && rule.action !== context.code) || (rule.argument1 !== undefined && rule.argument1 !== context.argument1) || (rule.argument2 !== undefined && rule.argument2 !== context.argument2)) continue;
      if (rule.count !== undefined) Atomics.add(new BigUint64Array(rule.count.buffer), rule.count.index, 1n);
      if (rule.gate !== undefined) {
        const gate = rule.gate, words = new Int32Array(gate.buffer);
        if (Atomics.compareExchange(words, gate.entered, 0, 1) === 0) {
          Atomics.notify(words, gate.entered);
          const deadline = performance.now() + gate.timeoutMs;
          while (Atomics.load(words, gate.released) === 0) {
            const remaining = deadline - performance.now();
            // Original diagnostic gate records timeout and still returns its
            // configured authorization; a wait is not a new SQL denial rule.
            if (remaining <= 0) {Atomics.store(words, gate.timedOut, 1); break;}
            Atomics.wait(words, gate.released, 0, remaining);
          }
        }
      }
      if (rule.decision === 'deny') decision = 'deny';
      else if (rule.decision === 'ignore' && decision === 'allow') decision = 'ignore';
    }
    return decision;
  };
}
