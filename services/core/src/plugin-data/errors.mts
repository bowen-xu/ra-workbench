import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';

/** `outcome` says what happened to the data: nothing started, rolled back, or
 * not confirmed. An unconfirmed commit leaves the connection fenced. */
export type PluginDataOutcome = 'notStarted' | 'rolledBack' | 'committed' | 'unknown';
export class PluginDataError extends Error {
  constructor(readonly code: string, message: string, readonly outcome: PluginDataOutcome,
    readonly details: Readonly<Record<string, JsonValue>> = {}, options?: ErrorOptions) {
    super(message, options); this.name = 'PluginDataError';
  }
  toJSON(): JsonValue {return {code: this.code, message: this.message, outcome: this.outcome, ...this.details};}
}
