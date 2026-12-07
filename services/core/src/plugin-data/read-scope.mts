import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';

/** Internal Core composition only. Neither the connection nor this scope is
 * exposed through plugin operations, participants or the public SDK. */
export interface PluginReadSelection {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly valueFormat?: 'exact-json';
  readonly signal?: AbortSignal;
}
export interface PluginReadScope {
  readonly db: Connection;
  read(payload: JsonValue): Promise<JsonValue>;
  readIn(payload: JsonValue): Promise<JsonValue>;
  requireRecovery(): void;
}
