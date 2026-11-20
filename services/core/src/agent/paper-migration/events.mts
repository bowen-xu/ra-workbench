// Original paper_migration/events.rs, c54f796: stable original identities and lossless event conversion.
import {createHash} from 'node:crypto';
import {defineSerde, normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {EventPayload, ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {LegacyTurn} from '../paper-migration.mts';
const MessagesSerde = defineSerde<readonly {role: string; content: string}[]>({kind: 'array', item: {kind: 'struct', denyUnknown: false, fields: {role: {shape: {kind: 'string'}}, content: {shape: {kind: 'string'}}}}});
export function decodeMessages(turn: LegacyTurn): [string, string][] {
  let parsed: [string, string][] | null = null;
  try {const messages = MessagesSerde.decode(Buffer.from(turn.messages_json)); if (messages.every(message => message.role === 'user' || message.role === 'assistant')) {const nonempty = messages.filter(message => message.content !== '').map(message => [message.role, message.content] as [string, string]); if (nonempty.length !== 0) parsed = nonempty;}} catch {/* Original fallback to the stored denormalized text. */}
  if (parsed !== null) {if (turn.user_message !== '' && !parsed.some(([role]) => role === 'user')) parsed.unshift(['user', turn.user_message]); if (turn.assistant_message !== '' && !parsed.some(([role]) => role === 'assistant')) parsed.push(['assistant', turn.assistant_message]); return parsed;}
  return [...(turn.user_message === '' ? [] : [['user', turn.user_message] as [string, string]]), ...(turn.assistant_message === '' ? [] : [['assistant', turn.assistant_message] as [string, string]])];
}
export function deterministicUuid(label: string): string {const bytes = createHash('sha256').update(label).digest().subarray(0, 16); bytes[6] = (bytes[6]! & 0x0f) | 0x50; bytes[8] = (bytes[8]! & 0x3f) | 0x80; const hex = bytes.toString('hex'); return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);}
export const legacyContextSnapshotId = (sessionId: string, turnId: string): string => deterministicUuid(`research-assistant:legacy-paper-context:${sessionId}:${turnId}`);
export function legacyTurnId(sessionId: string, turnId: string): string {try {return normalizeUuid(turnId);} catch {return deterministicUuid(`research-assistant:legacy-paper-turn:${sessionId}:${turnId}`);}}
export const legacyRequestId = (sessionId: string, turnId: string): string => deterministicUuid(`research-assistant:legacy-paper-request:${sessionId}:${turnId}`);
export function turnPayloads(sessionId: string, turn: LegacyTurn): EventPayload[] {
  const turnId = legacyTurnId(sessionId, turn.id), model: ModelIdentity = {providerId: rustTrim(turn.provider_id) === '' ? 'legacy' : turn.provider_id, modelId: rustTrim(turn.model_id) === '' ? 'legacy' : turn.model_id, revision: null};
  const attemptId = deterministicUuid(`research-assistant:legacy-paper-attempt:${sessionId}:${turn.id}`);
  const events: EventPayload[] = [{type: 'turnStarted', taskKind: 'regular', turnId, contextSnapshotId: legacyContextSnapshotId(sessionId, turn.id), model}, {type: 'phaseChanged', turnId, phase: 'runningModel'}, {type: 'modelRequestStarted', turnId, attemptId, model}, {type: 'modelResponseStarted', turnId, attemptId, responseId: 'legacy-' + turnId, model}];
  for (const [ordinal, [role, content]] of decodeMessages(turn).entries()) {const itemId = deterministicUuid(`research-assistant:legacy-paper-item:${sessionId}:${turn.id}:${ordinal}`); events.push({type: 'itemStarted', turnId, itemId, kind: {type: role === 'user' ? 'userMessage' : 'assistantMessage'}}); const characters = [...content]; for (let index = 0; index < characters.length; index += 65_536) events.push({type: 'textDelta', turnId, itemId, text: characters.slice(index, index + 65_536).join('')}); events.push({type: 'itemCompleted', turnId, itemId});}
  const unsigned = (value: bigint | null): bigint | null => value !== null && value >= 0n ? value : null;
  events.push({type: 'modelRequestFinished', turnId, attemptId, inputTokens: unsigned(turn.input_tokens), outputTokens: unsigned(turn.output_tokens)});
  if (turn.input_tokens !== null || turn.output_tokens !== null) events.push({type: 'usage', turnId, inputTokens: unsigned(turn.input_tokens), outputTokens: unsigned(turn.output_tokens)});
  events.push({type: 'turnFinished', turnId, outcome: turn.status === 'succeeded' ? 'completed' : turn.status === 'canceled' ? 'canceled' : turn.status === 'interrupted' ? 'interrupted' : 'failed'});
  return events;
}
