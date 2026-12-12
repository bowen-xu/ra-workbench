// Original execution/compaction/retained.rs: newest suffix under byte budget; never summarize a sliced transcript.
import { createHash } from 'node:crypto';
import { ModelError, type ModelMessage, type ContentPart } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import { restoreMessages, type ContextCheckpoint, type StoredMessage } from '@research-assistant/agent-core/context/checkpoint';
import { retainUsersWithByteBudget, type RetainedTextPolicy } from '@research-assistant/agent-core/context/retained-text';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import type { RetainedUserImages } from '../../execution.mts';
import { originalUserItem } from '../user-images.mts';
import { messageBytes } from '../request-bytes.mts';
import { compactionError } from '../compaction.mts';

export function retainedUsers(history: ConversationProjection, previous: ContextCheckpoint | null, budget: bigint, remoteSource: readonly ModelMessage[] | null, textPolicy: RetainedTextPolicy | null, userImages: RetainedUserImages): ModelMessage[] {
  let users: ModelMessage[] = [];
  if (previous !== null) {
    if (remoteSource !== null) {
      const images = new Map<string, Uint8Array>();
      for (const message of remoteSource) {
        if (message.kind === 'user' || message.kind === 'assistant') {
          for (const part of message.content) {
            if (part.kind === 'image') {
              images.set(createHash('sha256').update(part.bytes).digest('hex'), part.bytes);
            }
          }
        }
      }
      const resolve = (hash: string): Uint8Array | null => images.get(hash) ?? null;
      try {
        users.push(...restoreMessages(previous.retained.filter(message => message.role === 'user'), resolve));
      } catch (cause) {
        throw compactionError(cause);
      }
      const context = previous.canonical_context;
      if (context !== null) {
        const imageMessages: StoredMessage[] = context.messages.flatMap(message => {
          if (message.role !== 'user')
            return [];
          const content = message.content.filter(part => part.type === 'image');
          return content.length === 0 ? [] : [{
              role: 'user',
              source_item_id: message.source_item_id,
              content,
            }];
        });
        let restored;
        try {
          restored = restoreMessages(imageMessages, resolve);
        } catch (cause) {
          throw compactionError(cause);
        }
        const position = previous.retained.slice(0, Number(context.before_retained)).filter(message => message.role === 'user').length;
        users.splice(position, 0, ...restored);
      }
    } else {
      for (const message of previous.retained) {
        if (message.role === 'user') {
          const parts: ContentPart[] = message.content.filter(part => part.type === 'text').map(part => ({ kind: 'text', text: part.text }));
          if (parts.length !== 0) {
            users.push({
              kind: 'user',
              content: parts,
              sourceItemId: message.source_item_id,
            });
          }
        }
      }
    }
  }
  let view;
  try {
    view = previous === null ? history : history.contextTail(previous.source_watermark);
  } catch {
    throw RunError.fromModel(new ModelError('InvalidRequest'));
  }
  for (const turnId of view.turnOrder()) {
    const turn = view.turn(turnId);
    if (!turn)
      continue;
    for (const itemId of turn.itemOrder) {
      const item = turn.items.get(itemId);
      if (!item?.completed || item.kind.type !== 'userMessage')
        continue;
      const parts: ContentPart[] = [];
      if (remoteSource !== null && userImages.has(turnId) && itemId === originalUserItem(history, turnId)) {
        parts.push(...userImages.get(turnId)!);
      }
      if (item.text !== '')
        parts.push({ kind: 'text', text: item.text });
      if (parts.length !== 0) {
        users.push({
          kind: 'user',
          content: parts,
          sourceItemId: itemId,
        });
      } else if (remoteSource !== null) {
        throw RunError.fromModel(new ModelError('InvalidRequest'));
      }
    }
  }
  if (textPolicy !== null) {
    try {
      users = retainUsersWithByteBudget(users, textPolicy, budget, messageBytes);
    } catch (cause) {
      throw compactionError(cause);
    }
  } else if (remoteSource !== null && users.length !== 0) {
    const size = messageBytes([users.at(-1)!]);
    if (size === null || size > budget)
      throw new RunError('Budget');
  }
  let remaining = budget;
  const kept: ModelMessage[] = [];
  for (const user of users.reverse()) {
    const size = messageBytes([user]);
    if (size === null || size > remaining)
      break;
    remaining -= size;
    kept.push(user);
  }
  return kept.reverse();
}
