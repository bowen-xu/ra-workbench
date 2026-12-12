// Port of conversation/error.rs at Workbench c54f796.
// OpenAI Codex thread-store error adaptation, Apache-2.0; see third-party/codex.
import type { ConversationId } from './identity.mts';

const MESSAGES = {
  NotFound: 'conversation not found',
  AlreadyExists: 'conversation already exists',
  WriterConflict: 'conversation writer conflict',
  InvalidPage: 'invalid history page request',
  InvalidBatch: 'invalid conversation batch',
  Unavailable: 'conversation storage unavailable',
  CorruptHistory: 'conversation history is corrupt',
} as const;

export class StoreError extends Error {
  readonly code: keyof typeof MESSAGES | 'Persistence';
  readonly conversation_id: ConversationId | undefined;
  readonly diagnostic: string | undefined;
  constructor(code: StoreError['code'], details: {
    conversation_id?: ConversationId;
    diagnostic?: string;
  } = {}) {
    super(code === 'Persistence' ? `data_persistence_failed: ${details.diagnostic ?? ''}` : MESSAGES[code]);
    this.name = 'StoreError';
    this.code = code;
    this.conversation_id = details.conversation_id;
    this.diagnostic = details.diagnostic;
  }
}
export type StoreResult<T> = T;
