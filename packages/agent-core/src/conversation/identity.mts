// Port of conversation/identity.rs at Workbench c54f796.
import { sha1 } from '@noble/hashes/legacy.js';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

const uuidSerde = defineSerde<string>({ kind: 'uuid' });

export function normalizeUuid(value: string): string {
  return uuidSerde.decode(encodeJsonValue(value));
}
export type ConversationId = string;
export const ConversationId = { fromUuid: normalizeUuid, asUuid(value: ConversationId): string {
    return value;
  } };
export type WriterId = string;
export const WriterId = { fromUuid: normalizeUuid };

export interface WriterLease {
  readonly conversation_id: ConversationId;
  readonly writer_id: WriterId;
}
/** RFC 4122 UUIDv5 with the exact original child namespace and UTF-8 name bytes. */
export function childSubmissionRequestId(childId: string): string {
  const canonical = normalizeUuid(childId).replaceAll('-', '');
  const namespace = Uint8Array.from(canonical.match(/../gu) ?? [], byte => Number.parseInt(byte, 16));
  const name = new TextEncoder().encode('agent.child.submission:v1');
  const input = new Uint8Array(namespace.length + name.length);
  input.set(namespace);
  input.set(name, namespace.length);
  const bytes = sha1(input).slice(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 80;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
