// Original metadata/binding.rs. Complete owned input echo check, without duplicating preparation policy.
import {isDeepStrictEqual} from 'node:util';
import type {MetadataInputV1, MetadataPreparationV1} from '@research-assistant/workbench-backend-sdk/metadata';
import {MetadataFailure} from './outcome.mts';
export function check(input: MetadataInputV1, prepared: MetadataPreparationV1): void {
  let echo: MetadataInputV1;
  switch (prepared.kind) {case 'update': echo = {kind: 'update', input: prepared.plan.input}; break; case 'confirm': echo = {kind: 'confirm', input: prepared.outcome.input}; break; case 'fullApply': echo = {kind: 'fullApply', input: prepared.plan.input}; break; case 'fieldsApply': echo = {kind: 'fieldsApply', input: prepared.outcome.input}; break; case 'reject': echo = {kind: 'reject', input: prepared.plan.input}; break;}
  if (!isDeepStrictEqual(input, echo)) throw new MetadataFailure('preparation', {kind: 'binding'}, {state: 'notStarted'});
}
