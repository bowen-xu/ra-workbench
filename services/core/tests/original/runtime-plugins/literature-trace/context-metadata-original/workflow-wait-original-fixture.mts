/** Complete original analysis_workflow_waits.rs request/response/configure helpers. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {CAPABILITY_ID, CAPABILITY_VERSION} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {WorkflowInputV1Serde, WorkflowDecisionV1Serde, type WorkflowInputV1, type WorkflowDecisionV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {AiError} from '../../../../../src/ai/error.mts';
import type {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';
import {readManifest, array} from '../../native/package-original-fixture.mts';
import {Fixture, timeout, WAIT, tasks} from './fixture.mts';
import {withDb} from './data.mts';
export {Fixture, timeout, WAIT, tasks, withDb, encodePayload, WorkflowInputV1Serde, WorkflowDecisionV1Serde};
export type {WorkflowInputV1, WorkflowDecisionV1, CatalogOutput};
export function request(): WorkflowInputV1 {return {kind: 'validateStart', revision: 1n, hasTemplate: false};}
export function output(input: WorkflowInputV1, decision: WorkflowDecisionV1): CatalogOutput {return {kind: 'analysisWorkflow', outcome: {input: {cborBase64: encodePayload(input, WorkflowInputV1Serde)}, decisionCborBase64: encodePayload(decision, WorkflowDecisionV1Serde)}};}
export function response(): CatalogOutput {return output(request(), {kind: 'validated', rejection: null});}
export async function addCapability(f: Fixture): Promise<void> {
  const file = path.join(f.package_.path, 'writing/manifest.json'), manifest = await readManifest(file);
  array(manifest.provides).push({id: CAPABILITY_ID, version: BigInt(CAPABILITY_VERSION)});
  await fs.writeFile(file, encodeJsonValue(manifest));
}
export async function configure(f: Fixture, response: CatalogOutput): Promise<void> {await addCapability(f); await f.configure([response], null, false);}
/** The Rust enum destructure is retained rather than accepting a generic error. */
export function nativeFailure(error: unknown): NativeHostError {assert.ok(error instanceof AiError); assert.equal(error.kind, 'NativeWorkflow'); assert.ok(error.detail !== null && typeof error.detail === 'object' && 'failure' in error.detail); return error.detail.failure as NativeHostError;}
export async function failure<T>(pending: Promise<T>): Promise<unknown> {try {await pending;} catch (cause) {return cause;} return assert.fail('expected original failure');}
export async function hostAbsent(f: Fixture): Promise<void> {const guard = await f.service.hostMutex.acquire(); try {assert.equal(f.service.host, null);} finally {guard.release();}}
/** Rust timeout returns before the join is collected; retain release-before-join order. */
export async function timedJoin<T>(pending: Promise<T>): Promise<{readonly kind: 'finished'; readonly result: {readonly ok: true; readonly value: T} | {readonly ok: false; readonly cause: unknown}} | {readonly kind: 'timedOut'}> {
  const joined = pending.then(value => ({ok: true as const, value}), cause => ({ok: false as const, cause}));
  try {return {kind: 'finished', result: await timeout(joined, WAIT)};} catch {return {kind: 'timedOut'};}
}
/** Tokio Notify enrollment before spawning shutdown, using the same Core stop signal. */
export function stopping(f: Fixture): Promise<void> {return new Promise(resolve => {if (f.service.stopped.signal.aborted) resolve(); else f.service.stopped.signal.addEventListener('abort', () => resolve(), {once: true});});}
