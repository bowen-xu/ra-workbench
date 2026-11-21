/** Original service/tests.rs script/input/warm/wait_for_request/inputs helpers. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {TestContext} from 'node:test';
import type {SnapshotInput} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import {LiteratureTraceService, type DecidedTrace} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {literatureFixture, exists} from '../native/package-original-fixture.mts';
import {deadline, waitOwned} from '../../../../src/runtime-plugins/native/owned-task.mts';
import {service_INITIALIZE} from './foundations-original-resources.mts';
export const WAIT = 8000;
export const timeout = <T,>(pending: Promise<T>, milliseconds = WAIT): Promise<T> => deadline(milliseconds, signal => waitOwned(pending, signal));
export function script(body: string): Uint8Array {return Buffer.from(`#!/bin/sh\n${service_INITIALIZE}${body}\n`);}
export function input(): SnapshotInput {return {query: ' raw question ', row: null};}
export async function warm(t: TestContext, body: string) {
  const {root, catalog, key} = await literatureFixture(t, script(body)), staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision);
  assert.ok(staged.inputDirectory); const directory = staged.inputDirectory.path(), executable = staged.directory.path();
  const host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await timeout(host.initialize());
  const service = new LiteratureTraceService(catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();}
  return {root, service, key, directory, executable};
}
export async function waitForRequest(pending: Promise<DecidedTrace>, directory: string): Promise<void> {
  await timeout((async () => {
    for (;;) {
      // Original select polls the same pending request and fails if it resolves before the marker.
      await Promise.race([pending.then(result => assert.fail(`request finished early: ${JSON.stringify(result)}`), cause => {throw cause;}), sleep(5)]);
      if (await exists(path.join(directory, 'seen-request'))) break;
    }
  })());
}
export async function inputs(directory: string): Promise<string[]> {return (await fs.readdir(directory)).map(name => path.join(directory, name)).filter(file => path.basename(file).startsWith('note-trace-'));}
