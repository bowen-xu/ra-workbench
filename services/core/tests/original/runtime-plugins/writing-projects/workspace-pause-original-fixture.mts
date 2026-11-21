import {DataError} from '../../../../src/data-interface/error.mts';
/** Original compensation_pause.rs Pause/deny_rollback/close/check_result and rebuilt-editor pause source. */
import assert from 'node:assert/strict'; import {Flow} from '../../../../src/ai/structured-resource-validation/flow.mts'; import {Error as WorkspaceError} from '../../../../src/agent/writing-submission/workspace.mts';
import type {RestorationSource} from '../../../../src/agent/writing-submission/workspace/restoration-source.mts'; import type {CheckpointRecord} from '../../../../src/agent/writing-checkpoint-contracts.mts'; import type {FileIndex} from '../../../../src/agent/writing-workspace/index.mts';
import {createConcurrency} from './concurrency-original-node.mts'; import {type Fixture, type Binding, type Connection, db} from './workspace-original-fixture.mts';
export class Pause implements RestorationSource<string> {checkpoints = 0; indexes = 0; async checkpoint(_connection: Connection, _id: string, _path: string): Promise<CheckpointRecord | null> {this.checkpoints++; throw Flow.need('checkpoint');} async index(_path: string): Promise<FileIndex> {this.indexes++; throw Flow.need('index');}}
export async function denyRollback(f: Fixture, deny: boolean): Promise<void> {if (deny) await db(f, async connection => {createConcurrency().authorizer(connection, action => action.kind === 'transaction' && action.operation === 'rollback' ? 'deny' : 'allow');});}
export async function close(f: Fixture, binding: Binding, fenced: boolean): Promise<void> {await binding.service.shutdown(); if (fenced) await assert.rejects(f.store.sharedAgentConnection().shutdown(), cause => cause instanceof DataError && cause.kind === 'Admission' && cause.message.includes('data_recovery_required')); else await f.store.sharedAgentConnection().shutdown();}
export type Result<T> = {ok: true; value: T} | {ok: false; error: unknown};
export async function checkResult<T>(f: Fixture, result: Result<T>, fenced: boolean, expected: string): Promise<void> {assert.equal(result.ok, false); if (result.ok) assert.fail('source must pause'); const cause = result.error; if (fenced) {assert.ok(cause instanceof Flow && cause.kind === 'fail' && cause.failure.error instanceof WorkspaceError && cause.failure.error.kind === 'RecoveryRequired'); await assert.rejects(f.store.connection());} else {assert.ok(cause instanceof Flow && cause.kind === 'need' && cause.need === expected); await db(f, async connection => {assert.equal(connection.inTransaction, false);});}}
export async function capture<T>(body: () => Promise<T>): Promise<Result<T>> {try {return {ok: true, value: await body()};} catch (error) {return {ok: false, error};}}
export class PausingSource implements RestorationSource<string> {
  checkpoints = 0; indexes = 0; constructor(readonly record: CheckpointRecord, readonly phase: string) {}
  async checkpoint(_connection: Connection, _id: string, _path: string): Promise<CheckpointRecord | null> {this.checkpoints++; if (this.phase === 'checkpoint') throw Flow.need(this.phase); return structuredClone(this.record);}
  async index(_path: string): Promise<FileIndex> {this.indexes++; throw Flow.need(this.phase);}
}
