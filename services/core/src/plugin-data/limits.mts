/** Limits of one plugin transaction. Other writes wait while it runs. */
export const OPERATION_DEADLINE_MS = 30_000, STATEMENT_LIMIT = 10_000, RECEIPT_LIMIT = 256;
/** Time Core participants may add to an operation's deadline while they run. */
export const PARTICIPANT_EXTENSION_MS = 125_000;
/** Deepest cross-plugin read chain below the top-level operation. */
export const MAX_NESTED_READ_DEPTH = 2;
