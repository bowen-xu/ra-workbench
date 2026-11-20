import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {commandArgumentCodecs} from './commands/arguments.mts';

export type CommandName = keyof typeof commandArgumentCodecs;
export type CommandArguments<C extends CommandName> = ReturnType<(typeof commandArgumentCodecs)[C]['decode']>;

export class UnknownCommandError extends Error {
  readonly code = 'CORE_COMMAND_UNKNOWN';
  constructor() {super('CORE_COMMAND_UNKNOWN'); this.name = 'UnknownCommandError';}
}
export function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(commandArgumentCodecs, name);
}

/** Tauri first parsed the payload as Value, then deserialized each named argument.
 * Keep last-key-wins, missing Option arguments and ignored host parameters intact.
 * This boundary only decodes; service/window injection and execution belong to the host.
 */
export function decodeCommandArguments<C extends CommandName>(name: C, payload: Uint8Array): CommandArguments<C> {
  if (!isCommandName(name)) throw new UnknownCommandError();
  const value = decodeJsonValue(payload);
  return readShape(commandArgumentCodecs[name].shape, isJsonObject(value) ? value : {}) as CommandArguments<C>;
}
