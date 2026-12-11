// Original execution/user_images.rs: image identity belongs to the original admission item.
import type { ContentPart } from '@research-assistant/agent-core/model';
import { ModelError } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import { buildUserContent, type SubmissionStore, type SubmissionImage } from '@research-assistant/agent-core/submission';
import type { UserInput } from '@research-assistant/agent-api';
import { imageError, type RetainedUserImages } from '../execution.mts';

export async function evidenceParts(input: readonly UserInput[], turn: string, retained: RetainedUserImages, submissions: SubmissionStore): Promise<ContentPart[]> {
  let parts: ContentPart[];
  try {
    parts = await submissions.evidenceContent(input);
  } catch (cause) {
    throw RunError.fromModel(imageError(cause));
  }
  const images = parts.filter(part => part.kind === 'image');
  if (images.length !== 0) {
    retained.set(turn, [...(retained.get(turn) ?? []), ...images]);
  }
  return parts;
}

export function originalUserItem(history: ConversationProjection, turnId: string): string {
  const turn = history.turn(turnId);
  if (!turn || turn.taskKind !== 'regular') {
    throw RunError.fromModel(new ModelError('InvalidRequest'));
  }
  const id = turn.itemOrder.find(id => turn.items.get(id)?.kind.type === 'userMessage');
  if (!id || !turn.items.get(id)?.completed) {
    throw RunError.fromModel(new ModelError('InvalidRequest'));
  }
  return id;
}

export function imageParts(images: readonly SubmissionImage[]): ContentPart[] {
  try {
    return buildUserContent('', images).filter(part => part.kind === 'image');
  } catch (cause) {
    throw RunError.fromModel(imageError(cause));
  }
}
