/** Original bibliography_mutations.rs::call and bibliography_runtime.rs::list helpers. */
import assert from 'node:assert/strict'; import type {Call} from '../../../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {Fixture} from './foundation-original-fixture.mts'; import {read, type AppStore} from './files-session-original-fixture.mts';
export function call(f: Fixture, owner: AppStore, call: Call) {return read(f, owner.clone(), f.active, {kind: 'Bibliography', call});}
export async function list(f: Fixture, owner: AppStore) {const result = await read(f, owner.clone(), f.active, {kind: 'Bibliography', call: {kind: 'List', includeUnusedAutomatic: false}}); assert.equal(result.kind, 'Bibliography'); if (result.kind !== 'Bibliography') assert.fail('full list'); return result.entries;}
