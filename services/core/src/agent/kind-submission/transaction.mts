// Original agent/reading_submission/transaction.rs, c54f796: only Unknown is a production item.
// Legacy transaction::prepare/run and their panic/rollback tests are individually cfg(test).
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';

export interface Unknown {
  conversationId: string;
  requestId: string;
  phase: string;
  safeCause: string;
  sqliteCode: string | null;
  sqliteExtendedCode: number | null;
}
export const UnknownSerde = defineSerde<Unknown>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    phase: { shape: { kind: 'string' } },
    safeCause: { shape: { kind: 'string' } },
    sqliteCode: { shape: { kind: 'option', item: { kind: 'string' } } },
    sqliteExtendedCode: { shape: { kind: 'option', item: { kind: 'i32' } } },
  },
});
