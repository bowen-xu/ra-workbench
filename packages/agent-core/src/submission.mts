// Immutable versioned submission from submission.rs, Workbench c54f796. Admission is not permission.
import { SubmissionError } from '@research-assistant/agent-api';
import type { ContextText, UserInput } from '@research-assistant/agent-api';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type { SubmissionInput } from './submission.wire.mts';
import { InstructionConfigSnapshotSerde } from './config.wire.mts';
import { validateSnapshots } from './config.mts';
import { sameSkillIdentity, validateSubmissionSkills } from './skills.mts';
import { validate as validateUserInput } from './user-input.mts';
import { content as evidenceContent } from './user-input/evidence.mts';
import type { InstructionFragment } from './instructions.wire.mts';
import type { ContentPart } from './model/types.mts';
import type { SteeringInput } from './steering.mts';
import { HistoricalTurnInput } from './submission/history.mts';
import { validateImageReferences } from './submission/image-references.mts';
import type { SubmissionImageReference } from './submission/image-references.mts';
import { rustTrim, utf8Length } from './primitives.mts';

export type { ContextText, ContextSourceKind } from '@research-assistant/agent-api';
export { ContextTextSerde, ContextSourceKindSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
export { SubmissionError, retrievalContext } from '@research-assistant/agent-api';
export type { SubmissionInput } from './submission.wire.mts';
export { SubmissionInputSerde } from './submission.wire.mts';
export { HistoricalTurnInput, validateImageReferences };
export type { SubmissionImageReference };

function invalid(): never {
  throw new SubmissionError('InvalidInput');
}
const userInputArray = defineSerde<readonly UserInput[]>({ kind: 'array', item: { kind: 'ref', resolve: () => UserInputSerde.shape } });
const configsArray = defineSerde<SubmissionInput['instructionConfigs']>({
  kind: 'array',
  item: { kind: 'ref', resolve: () => InstructionConfigSnapshotSerde.shape },
});

export function validateSubmissionInput(input: SubmissionInput): void {
  validateSubmissionInputWithImageReferences(input, []);
}

export function validateSubmissionInputWithImageReferences(input: SubmissionInput, images: readonly SubmissionImageReference[]): void {
  validateImageReferences(images);
  if (input.remoteCompactionV2 !== null && input.model.providerId !== 'openai') {
    invalid();
  }
  if (input.serviceTier !== null && (input.model.providerId !== 'openai' || !['fast', 'default'].includes(input.serviceTier))) {
    invalid();
  }
  validateUserInput(input.userInput, input.text);
  const injected = new Set<string>();
  let instructionBytes = 0n;
  for (const prompt of input.skillInstructions) {
    const skill = input.skills.find(skill => sameSkillIdentity(skill.descriptor.identity, prompt.identity));
    if (skill === undefined)
      invalid();
    instructionBytes += utf8Length(prompt.contents);
    const key = JSON.stringify([prompt.identity.environment_id, prompt.identity.source_id]);
    if (!skill.explicit || skill.descriptor.name !== prompt.name || injected.has(key) || prompt.contents === ''
      || prompt.contents.includes('\0') || instructionBytes > 1048576n) {
      invalid();
    }
    injected.add(key);
  }
  const name = (value: string): boolean => rustTrim(value) !== '' && utf8Length(value) <= 1024n && !value.includes('\0');
  const modelName = (value: string): boolean => name(value) && [...value].length <= 256;
  if (rustTrim(input.text) === '' && images.length === 0 || utf8Length(input.text) > 1048576n
    || !modelName(input.model.providerId) || !modelName(input.model.modelId)
    || input.model.revision !== null && !modelName(input.model.revision)
    || input.reasoningEffort !== null && !name(input.reasoningEffort)) {
    invalid();
  }
  validateInstructions(input.instructions);
  try {
    validateSnapshots(input.instructionConfigs);
  } catch {
    invalid();
  }
  let skillSize: bigint;
  try {
    skillSize = validateSubmissionSkills(input.skills);
  } catch {
    return invalid();
  }
  let configSize = 0n, userSize = 0n;
  try {
    if (input.instructionConfigs.length !== 0) {
      configSize = BigInt(configsArray.encode(input.instructionConfigs).length);
    }
    if (input.userInput.length !== 0) {
      userSize = BigInt(userInputArray.encode(input.userInput).length);
    }
  } catch {
    invalid();
  }
  let size = utf8Length(input.text) + userSize + instructionBytes + configSize + skillSize
    + input.instructions.reduce((sum, entry) => sum + utf8Length(entry.text), 0n);
  if (size > 8388608n)
    invalid();
  const sourceIds = new Set<string>();
  for (const source of input.context) {
    if (!name(source.sourceId) || !name(source.resourceId) || !name(source.revision)
      || source.anchor !== null && (rustTrim(source.anchor) === '' || utf8Length(source.anchor) > 65536n || source.anchor.includes('\0'))
      || sourceIds.has(source.sourceId)) {
      invalid();
    }
    sourceIds.add(source.sourceId);
    size += utf8Length(source.text) + (source.anchor === null ? 0n : utf8Length(source.anchor));
    if (size > 8388608n)
      invalid();
  }
}

function validateInstructions(entries: readonly InstructionFragment[]): void {
  if (entries.length > 256)
    invalid();
  const identities = new Set<string>();
  let bytes = 0n;
  for (const entry of entries) {
    const key = JSON.stringify([entry.environmentId, entry.scopeId, entry.sourceId]);
    if ([entry.environmentId, entry.scopeId, entry.sourceId, entry.revision].some(value => rustTrim(value) === '' || utf8Length(value) > 1024n || value.includes('\0')) || identities.has(key)) {
      invalid();
    }
    identities.add(key);
    const valid = entry.disposition === 'included' ? entry.originalBytes === utf8Length(entry.text) && rustTrim(entry.text) !== ''
      : entry.disposition === 'truncated' ? entry.originalBytes > utf8Length(entry.text) : entry.text === '';
    bytes += utf8Length(entry.text);
    if (!valid || bytes > 1048576n)
      invalid();
  }
}

export interface SubmissionRecord {
  readonly conversation_id: string;
  readonly request_id: string;
  readonly turn_id: string;
  readonly context_snapshot_id: string;
  readonly input: SubmissionInput;
}
export type SubmissionFuture<T> = Promise<T>;
/** Original storage trait and exact text-only defaults; no default launches work. */
export abstract class SubmissionStore {
  async evidenceContent(input: readonly UserInput[]): Promise<ContentPart[]> {
    return evidenceContent(input, () => {
      throw new SubmissionError('Unavailable');
    });
  }
  async getImageReferences(_conversationId: string, _requestId: string): Promise<SubmissionImageReference[]> {
    return [];
  }
  async getHistorySteering(_conversationId: string, _turnId: string): Promise<SteeringInput[]> {
    return [];
  }
  async getHistoryInput(conversationId: string, turnId: string): Promise<HistoricalTurnInput> {
    const record = await this.getByTurn(conversationId, turnId);
    if (record.conversation_id !== conversationId || record.turn_id !== turnId) {
      throw new SubmissionError('Corrupt');
    }
    return HistoricalTurnInput.fromRecord(conversationId, record);
  }
  abstract getByTurn(conversationId: string, turnId: string): Promise<SubmissionRecord>;
  abstract put(conversationId: string, requestId: string, input: SubmissionInput): Promise<SubmissionRecord>;
  abstract get(conversationId: string, requestId: string): Promise<SubmissionRecord>;
}

export interface SubmissionImage {
  readonly source_id: string;
  readonly media_type: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

export function validateSubmissionImage(image: SubmissionImage): void {
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (rustTrim(image.source_id) === '' || utf8Length(image.source_id) > 1024n || image.media_type !== 'image/png'
    || !/^[0-9a-f]{64}$/u.test(image.sha256) || image.bytes.length === 0 || image.bytes.length > 20 * 1024 * 1024
    || !png.every((byte, index) => image.bytes[index] === byte)) {
    invalid();
  }
}

export function validateSubmissionImages(images: readonly SubmissionImage[]): void {
  if (images.length > 64)
    invalid();
  const ids = new Set<string>(), hashes = new Set<string>();
  for (const image of images) {
    validateSubmissionImage(image);
    if (ids.has(image.source_id) || hashes.has(image.sha256))
      invalid();
    ids.add(image.source_id);
    hashes.add(image.sha256);
  }
}

export function buildUserContent(text: string, images: readonly SubmissionImage[]): ContentPart[] {
  if (rustTrim(text) === '' && images.length === 0)
    invalid();
  validateSubmissionImages(images);
  const parts: ContentPart[] = text === '' ? [] : [{ kind: 'text', text }];
  for (const image of images) {
    parts.push({
      kind: 'image',
      mediaType: image.media_type,
      bytes: image.bytes.slice(),
    });
  }
  return parts;
}
export abstract class ImageMaterializer {
  abstract materialize(conversationId: string, requestId: string): Promise<SubmissionImage[]>;
  abstract materializeHistory(conversationId: string, turnId: string): Promise<SubmissionImage[]>;
  async materializeHistoryImages(conversationId: string, turnId: string, requiredSha256: readonly string[]): Promise<SubmissionImage[]> {
    return (await this.materializeHistory(conversationId, turnId)).filter(image => requiredSha256.includes(image.sha256));
  }
}
