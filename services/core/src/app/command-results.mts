import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SerdeError, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {isCommandName, UnknownCommandError} from './command-arguments.mts';
import {commandResultCodecs} from './commands/results.mts';

/** Private transport values. JSON and original tauri::ipc::Response bytes stay distinct. */
import type {EncodedCommandResult} from './command-protocol.mts';
export type {EncodedCommandResult} from './command-protocol.mts';
export function encodeCoreCommandResult(name: string, value: unknown): EncodedCommandResult {
  if (!isCommandName(name)) throw new UnknownCommandError();
  const result = commandResultCodecs[name] as {readonly kind: 'bytes'} | {readonly kind: 'json'; readonly codec: {readonly shape: Parameters<typeof writeShape>[0]}};
  if (result.kind === 'bytes') {
    if (!(value instanceof Uint8Array)) throw new SerdeError();
    return {kind: 'bytes', bytes: new Uint8Array(value)};
  }
  return {kind: 'json', bytes: encodeJsonValue(writeShape(result.codec.shape, value))};
}
