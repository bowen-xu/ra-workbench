/** Pure assertions and UUID conversion from the original note/text-tool test
 * fixtures. Native diagnostics do not require their SQL/Agent fixture graph. */
import assert from 'node:assert/strict';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export function object(value: JsonValue | undefined): Record<string, JsonValue> {assert.ok(value !== undefined && isJsonObject(value)); return value;}
export function must<T>(value: T | null | undefined): T {assert.ok(value !== null && value !== undefined); return value;}
export function uuidFromU128(value: bigint): string {return value.toString(16).padStart(32, '0').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');}
