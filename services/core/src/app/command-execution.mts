import {activeCommandBindings} from './command-bindings.mts';
import {isCommandName, UnknownCommandError} from './command-arguments.mts';
import type {CommandContext} from './command-context.mts';
import {commandExecutors} from './commands/execution.mts';

/** Results and failures stay owned domain values until the wire-result boundary.
 * Do not structured-clone them or JSON.stringify classes/bigints here.
 */
export async function executeCoreCommand(context: CommandContext, name: string, payload: Uint8Array,
  platform: NodeJS.Platform = process.platform, allowRuntimeOperation = false): Promise<unknown> {
  if (!isCommandName(name) || (!allowRuntimeOperation && !activeCommandBindings(platform).some(binding => binding.name === name))) {
    throw new UnknownCommandError();
  }
  return await commandExecutors[name](context, payload);
}
