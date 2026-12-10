/** Original structured_generation/{tests,completion_tests}.rs database fixture. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
export {json, object} from '../provider-original/fixture.mts';
export {source as writingSource} from '../../workspace-resources/test-sources.mts';
export function array(value: JsonValue | undefined): JsonValue[] {assert.ok(Array.isArray(value)); return value;}
/** Unit tests own the mutable clone before editing saved configuration fields. */
export function mutable(value: JsonValue | undefined): Record<string, JsonValue> {assert.ok(value !== undefined && isJsonObject(value)); return value;}
export async function database() {
  const db = await openFixtureConnection(':memory:'); await migrate(db);
  await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Paper','now','now')");
  const conversation = randomUUID(); await db.run("insert into agent_conversations(id,title) values(?1,'Internal task')", [conversation]);
  return {db, conversation};
}
