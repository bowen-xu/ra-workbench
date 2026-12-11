// Durable boundaries adapted from Codex paginated_fork ThroughTurn, Apache-2.0.
// Pinned e363b08c9175ac1cbe5893615dd2cb9ddf95043b; Workbench c54f796 port.
import type { ConversationBinding, ConversationSummary, CatalogMutationStatus } from './catalog.mts';
import { CatalogError, CatalogMutationError } from './catalog.mts';
import type { ConversationId } from './identity.mts';
import { ConversationProjection } from '../protocol/projection.mts';
import type { AgentEvent } from '../protocol/event.mts';
import { isNilUuid } from '../primitives.mts';

export interface ConversationForkRequest {
  readonly child_id: ConversationId;
  readonly parent_id: ConversationId;
  readonly through_turn_id: string;
  readonly binding: ConversationBinding;
}

export interface ConversationFork {
  readonly conversation: ConversationSummary;
  readonly parent_id: ConversationId;
  readonly through_turn_id: string;
  readonly parent_end_seq: bigint;
}

export interface ConversationForkOrigin {
  readonly parent: ConversationSummary;
  readonly through_turn_id: string;
  readonly parent_end_seq: bigint;
}
export abstract class ConversationForkStore {
  abstract fork(request: ConversationForkRequest): Promise<ConversationFork>;
  async forkInEpoch(_request: ConversationForkRequest, _expectedEpoch: string): Promise<ConversationFork> {
    throw new CatalogMutationError(new CatalogError('Unavailable'));
  }
  async forkStatus(_request: ConversationForkRequest): Promise<CatalogMutationStatus> {
    throw new CatalogMutationError(new CatalogError('Unavailable'));
  }
}

export interface ConversationForkReader {
  readOrigin(child: ConversationId, binding: ConversationBinding): Promise<ConversationForkOrigin | null>;
}

export function materializeForkHistory(request: ConversationForkRequest, events: readonly AgentEvent[]): AgentEvent[] {
  if (isNilUuid(request.child_id) || request.child_id === request.parent_id) {
    throw new CatalogError('InvalidInput');
  }
  const end = completedForkBoundary(request.parent_id, request.through_turn_id, events);
  return events.slice(0, Number(end)).map(event => event.inheritedBy(request.child_id));
}
/** Exclusive slice length / one-based terminal sequence, preserving unknown-effect barriers. */
export function completedForkBoundary(parent: ConversationId, throughTurn: string, events: readonly AgentEvent[]): bigint {
  if (isNilUuid(parent) || isNilUuid(throughTurn)) {
    throw new CatalogError('InvalidInput');
  }
  const projection = new ConversationProjection(parent);
  let boundary: bigint | null = null;
  for (const [index, event] of events.entries()) {
    if (event.seq() !== BigInt(index) + 1n)
      throw new CatalogError('Corrupt');
    try {
      projection.apply(event);
    } catch {
      throw new CatalogError('Corrupt');
    }
    const payload = event.payload();
    if (payload.type === 'turnFinished' && payload.turnId === throughTurn) {
      boundary = BigInt(index) + 1n;
    }
  }
  if (projection.hasUnknownToolOutcome())
    throw new CatalogError('Busy');
  if (boundary !== null)
    return boundary;
  throw new CatalogError(projection.turn(throughTurn) !== undefined ? 'Busy' : 'NotFound');
}
