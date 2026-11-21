/** Original TempDir / serde_json observations, shared by the source-only platform cases. */
import assert from 'node:assert/strict';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {TestContext} from 'node:test';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export async function temporaryDirectory(t: TestContext): Promise<string> {
  const parent = fileURLToPath(new URL('../../../../../.tmp/stages-3/platform-services/', import.meta.url));
  await fs.mkdir(parent, {recursive: true}); const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(() => fs.rm(root, {recursive: true, force: true})); return root;
}
export function object(value: JsonValue | undefined): Record<string, JsonValue> {assert.ok(isJsonObject(value)); return value;}
export function array(value: JsonValue | undefined): JsonValue[] {assert.ok(Array.isArray(value)); return value;}
export function stringify(value: JsonValue): string {return Buffer.from(encodeJsonValue(value)).toString();}
export function parse(value: string): JsonValue {return decodeJsonValue(Buffer.from(value));}
export function failure(action: () => unknown): unknown {try {action();} catch (cause) {return cause;} assert.fail('original operation unexpectedly succeeded');}
export async function rejection(action: () => Promise<unknown>): Promise<unknown> {try {await action();} catch (cause) {return cause;} assert.fail('original operation unexpectedly succeeded');}
export async function exists(file: string): Promise<boolean> {try {await fs.stat(file); return true;} catch (cause) {if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') return false; throw cause;}}
