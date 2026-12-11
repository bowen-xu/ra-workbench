// Original bounded child-task policy, agent-core/src/subtasks.rs, Workbench c54f796.
// Scheduling/persistence stay in the host. Adapted from Codex child-turn lifecycle.
import { hasControl, isNilUuid, rustTrim, utf8Length } from './primitives.mts';

export { MAX_DEPTH, MAX_PROMPT_BYTES } from './subtasks.wire.mts';
import { MAX_DEPTH, MAX_PROMPT_BYTES } from './subtasks.wire.mts';

export class SubtaskError extends Error {
  readonly code: 'InvalidIdentity' | 'DepthExceeded' | 'BudgetExpanded' | 'PermissionExpanded' | 'InvalidRequest';
  constructor(code: SubtaskError['code']) {
    const messages = {
      InvalidIdentity: 'invalid subtask identity',
      DepthExceeded: 'subtask depth exceeds the policy',
      BudgetExpanded: 'subtask budget exceeds its parent',
      PermissionExpanded: 'subtask permissions exceed its parent',
      InvalidRequest: 'invalid subtask request',
    } as const;
    super(messages[code]);
    this.name = 'SubtaskError';
    this.code = code;
  }
}

export interface SpawnRequestFields {
  readonly prompt: string;
  readonly context_snapshot_id: string;
  readonly model_calls: bigint;
  readonly tool_calls: bigint;
  readonly approved_servers: ReadonlySet<string>;
}
/** Tool request only. The host chooses identity/model/permissions and cannot expand them. */
export class SpawnRequest implements SpawnRequestFields {
  readonly prompt: string;
  readonly context_snapshot_id: string;
  readonly model_calls: bigint;
  readonly tool_calls: bigint;
  readonly approved_servers: ReadonlySet<string>;
  constructor(value: SpawnRequestFields) {
    this.prompt = value.prompt;
    this.context_snapshot_id = value.context_snapshot_id;
    this.model_calls = value.model_calls;
    this.tool_calls = value.tool_calls;
    this.approved_servers = new Set(value.approved_servers);
  }
  validate(): void {
    validateSpawnRequest(this);
  }
  clone(): SpawnRequest {
    return new SpawnRequest(this);
  }
}

export function validateSpawnRequest(request: SpawnRequestFields): void {
  if (rustTrim(request.prompt) === '' || utf8Length(request.prompt) > BigInt(MAX_PROMPT_BYTES)
    || isNilUuid(request.context_snapshot_id) || request.model_calls === 0n || request.tool_calls === 0n
    || [...request.approved_servers].some(server => server === '' || utf8Length(server) > 128n || hasControl(server))) {
    throw new SubtaskError('InvalidRequest');
  }
}
export type SubtaskFuture<Spawned> = Promise<Spawned>;

export interface SubtaskSpawner<Request, Spawned> {
  spawnSubtask(parent: string, request: Request): SubtaskFuture<Spawned>;
}
/** Original blanket Fn implementation, retaining the constructor-injected host. */
export function subtaskSpawner<Request, Spawned>(spawn: (parent: string, request: Request) => SubtaskFuture<Spawned>): SubtaskSpawner<Request, Spawned> {
  return { spawnSubtask: (parent, request) => spawn(parent, request) };
}

export interface SubtaskSpec {
  readonly parent_conversation_id: string;
  readonly child_conversation_id: string;
  readonly parent_context_snapshot_id: string;
  readonly child_context_snapshot_id: string;
  readonly depth: number;
  readonly model_calls: bigint;
  readonly tool_calls: bigint;
  readonly approved_servers: ReadonlySet<string>;
}

export function validateChild(parent: SubtaskSpec, child: SubtaskSpec): void {
  if (parent.child_conversation_id !== child.parent_conversation_id || parent.child_context_snapshot_id !== child.parent_context_snapshot_id
    || isNilUuid(child.child_conversation_id) || isNilUuid(child.child_context_snapshot_id) || child.child_conversation_id === child.parent_conversation_id
    || child.depth !== Math.min(255, parent.depth + 1)) {
    throw new SubtaskError('InvalidIdentity');
  }
  if (child.depth > MAX_DEPTH)
    throw new SubtaskError('DepthExceeded');
  if (child.model_calls > parent.model_calls || child.tool_calls > parent.tool_calls) {
    throw new SubtaskError('BudgetExpanded');
  }
  if ([...child.approved_servers].some(server => !parent.approved_servers.has(server))) {
    throw new SubtaskError('PermissionExpanded');
  }
}
