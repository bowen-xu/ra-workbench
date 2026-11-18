import assert from'node:assert/strict';import path from'node:path';import{readFile}from'node:fs/promises';
export const MARKER='.synthetic-agent-io-fixture';export const MARKER_BYTES=Buffer.from('research-assistant-synthetic-io-v2');
export async function assertFixture(root:string):Promise<void>{assert.ok(path.isAbsolute(root));assert.deepEqual(await readFile(path.join(root,MARKER)),MARKER_BYTES);}
