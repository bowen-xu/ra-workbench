// Original protocol/projection_rollback.rs tests, Workbench c54f796; execute after whole-source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AgentEvent, ConversationProjection, decodeAgentEvent, encodeAgentEvent} from '../../src/protocol/index.mts';
import {emit, model, uuid} from './projection-fixture.mts';

function turn(history: ConversationProjection, id: number, users: number, log: AgentEvent[]): void {
  const turnId = uuid(id);
  log.push(emit(history, {type: 'turnStarted', turnId, contextSnapshotId: uuid(id + 100), model,
    taskKind: users === 0 ? 'compact' : 'regular'}));
  for (let n = 0; n < users; n++) {
    const itemId = uuid(id * 1000 + n);
    log.push(emit(history, {type: 'itemStarted', turnId, itemId, kind: {type: 'userMessage'}}));
    log.push(emit(history, {type: 'textDelta', turnId, itemId, text: 'user'}));
    log.push(emit(history, {type: 'itemCompleted', turnId, itemId}));
  }
  log.push(emit(history, {type: 'turnFinished', turnId, outcome: 'completed'}));
}
test('rollback_replays_across_compact_turns_and_counts_multiple_steers_as_one_user_turn', () => {
  const id = uuid(1), history = new ConversationProjection(id), log: AgentEvent[] = [];
  turn(history, 10, 1, log); const watermark = history.seq();
  turn(history, 20, 0, log); turn(history, 30, 2, log); turn(history, 40, 0, log);
  const beforeSeq = history.seq();
  const marker = emit(history, {type: 'conversationRolledBack', turnId: uuid(40), userTurns: 1}); log.push(marker);
  assert.equal(history.seq(), beforeSeq + 1n); assert.deepEqual(history.turnOrder(), [uuid(10), uuid(20)]);
  assert.equal(history.turn(uuid(30)), undefined); assert.equal(history.contextTail(watermark).turn(uuid(30)), undefined);
  assert.equal(history.apply(marker), 'alreadyApplied');
  const replay = new ConversationProjection(id);
  for (const event of log) replay.apply(decodeAgentEvent(encodeAgentEvent(event)));
  assert.ok(history.equals(replay));
  const before = history.clone();
  const stale = AgentEvent.new(id, history.seq() + 1n, 1n, uuid(1), {type: 'turnStarted', turnId: uuid(30),
    contextSnapshotId: uuid(130), model, taskKind: 'regular'});
  assert.throws(() => history.apply(stale)); assert.ok(history.equals(before));
  log.push(emit(history, {type: 'conversationRolledBack', turnId: uuid(20), userTurns: 1}));
  assert.deepEqual(history.turnOrder(), []); turn(history, 50, 1, log); assert.deepEqual(history.turnOrder(), [uuid(50)]);
  emit(history, {type: 'turnStarted', turnId: uuid(60), contextSnapshotId: uuid(160), model, taskKind: 'regular'});
  const beforeItem = history.clone();
  const reused = AgentEvent.new(id, history.seq() + 1n, 1n, uuid(1), {type: 'itemStarted', turnId: uuid(60),
    itemId: uuid(30_000), kind: {type: 'userMessage'}});
  assert.throws(() => history.apply(reused)); assert.ok(history.equals(beforeItem));
});

class TestProjection extends ConversationProjection {
  rollbackForTest(last: string, count: number): void {this.rollback(last, count);}
}
test('stale_active_and_excessive_rollbacks_leave_projection_unchanged', () => {
  const history = new TestProjection(uuid(1)), log: AgentEvent[] = [];
  turn(history, 10, 1, log);
  for (const [last, count] of [[10, 0], [10, 2], [20, 1]] as const) {
    const before = history.clone(); assert.throws(() => history.rollbackForTest(uuid(last), count)); assert.ok(history.equals(before));
  }
  emit(history, {type: 'turnStarted', turnId: uuid(20), contextSnapshotId: uuid(21), model, taskKind: 'regular'});
  const before = history.clone(); assert.throws(() => history.rollbackForTest(uuid(20), 1)); assert.ok(history.equals(before));
});
