// Original hbs_storage/tests.rs shared fixture, c54f796.
import assert from 'node:assert/strict';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {openFixtureConnection} from '../agent/sqlite-fixture-owner.mts';
import sqlite3 from '@appthreat/sqlite3';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection} from '../../../src/storage/connection.mts';
import {migrate} from '../../../src/storage/testing-migrations.mts';
import {type Commit, parse, field, read} from '../../../src/hbs-storage/index.mts';
export {sqlite3, migrate, read, openFixtureConnection as openDatabase}; export type {Connection, JsonValue};
export async function database(): Promise<Connection> {const db = await openFixtureConnection(); await migrate(db); return db;}
export function note(): JsonValue {return {schemaVersion: 1n, pageId: '00000000-0000-4000-8000-000000000186', blocks: [{id: 'block-one', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: '原文', styles: []}]}, children: []}]};}
export function object(value: JsonValue | undefined): {[key: string]: JsonValue} {assert.ok(isJsonObject(value)); return value;}
export function array(value: JsonValue | undefined): JsonValue[] {assert.ok(Array.isArray(value)); return value;}
export function at(value: JsonValue, ...path: readonly (string | number)[]): JsonValue {let result: JsonValue | undefined = value; for (const key of path) {result = typeof key === 'number' ? array(result)[key] : object(result)[key];} assert.notEqual(result, undefined); return result as JsonValue;}
export function assign(value: JsonValue, path: readonly (string | number)[], update: JsonValue): void {const key = path.at(-1); assert.notEqual(key, undefined); let target = value; for (const part of path.slice(0, -1)) target = at(target, part); if (typeof key === 'number') array(target)[key] = update; else object(target)[String(key)] = update;}
export function integer(value: JsonValue): bigint {assert.ok(typeof value === 'number' || typeof value === 'bigint'); return toI64(value);}
export function request(id: string, version: bigint, saved: JsonValue, baseline: JsonValue): Commit {return {id, expectedVersion: version, saved, baseline};}
export async function value(db: Connection, sql: string, params: readonly unknown[] = []): Promise<unknown> {const row = await db.get(sql, params) as Record<string, unknown> | undefined; assert.ok(row); return Object.values(row)[0];}
export async function count(db: Connection, sql: string, params: readonly unknown[] = []): Promise<bigint> {const result = await value(db, sql, params); assert.ok(typeof result === 'number' || typeof result === 'bigint'); return toI64(result);}
export function checkpoint(kind: string, snapshot: JsonValue, content: JsonValue): JsonValue {return {format: 1n, kind, observed: snapshot, content, ancestor: at(snapshot, 'saved'), baselineAncestor: at(snapshot, 'baseline'), ordinary: []};}
export function parsed(value: unknown): JsonValue {assert.equal(typeof value, 'string'); return parse(String(value));}
