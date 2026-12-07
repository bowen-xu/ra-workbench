import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ApplicationHandleError} from '../runtime/app-handle.mts';
import {OwnedTask} from '../runtime-plugins/native/owned-task.mts';
import {RuntimePluginError} from '../runtime-plugins/index.mts';
import {decodeDependencyInstallation, decodeMarketInstallation, installMarketPlugin, installMissingDependencies, listPluginMarket} from '../runtime-plugins/market/index.mts';
import type {CommandContext} from './command-context.mts';
import type {CommandReply} from './command-protocol.mts';
import {decodeConversationBindingsRequest, READ_CONVERSATION_BINDINGS, READ_CONVERSATION_BINDING_RESOLUTIONS, readConversationBindings, readConversationBindingResolutions} from '../agent/conversation-bindings.mts';
import {CatalogCommandError} from '../agent/catalog-commands.mts';

/** Commands added after the migrated command tables. Their JSON shapes and
 * errors belong to the owner named here. */
const commands: ReadonlyMap<string, (context: CommandContext, payload: JsonValue) => Promise<JsonValue>> = new Map([
  [READ_CONVERSATION_BINDINGS, async (context, payload) => readConversationBindings(context.application.state('AppStore'), decodeConversationBindingsRequest(payload))],
  [READ_CONVERSATION_BINDING_RESOLUTIONS, async (context, payload) => readConversationBindingResolutions(context.application.state('AppStore'), decodeConversationBindingsRequest(payload))],
  ['list_plugin_market', async (context: CommandContext): Promise<JsonValue> => listPluginMarket(context.application.state('RuntimePluginCatalog'))],
  ['install_market_plugin', async (context: CommandContext, payload: JsonValue): Promise<JsonValue> => {
    const request = decodeMarketInstallation(payload), catalog = context.application.state('RuntimePluginCatalog');
    const {package: installed, dependencies} = await installMarketPlugin(catalog, request);
    // Dependencies were added first because the chosen package requires them.
    return {packageKey: installed.packageKey, manifest: installed.manifest,
      dependencies: dependencies.map(package_ => ({packageKey: package_.packageKey, manifest: package_.manifest}))};
  }],
  // What an installed plugin requires and this machine lacks, so that it can be
  // enabled; Settings turns the result on with the plugin.
  ['install_plugin_dependencies', async (context: CommandContext, payload: JsonValue): Promise<JsonValue> => {
    const request = decodeDependencyInstallation(payload), catalog = context.application.state('RuntimePluginCatalog');
    const dependencies = await installMissingDependencies(catalog, request.pluginId, undefined, request.expectedRevision);
    return {pluginId: request.pluginId, dependencies: dependencies.map(package_ => ({packageKey: package_.packageKey, manifest: package_.manifest}))};
  }],
]);
export const isExtensionCommand = (command: string): boolean => commands.has(command);

export async function dispatchExtensionCommand(context: CommandContext, requestId: string, command: string, bytes: Uint8Array): Promise<CommandReply> {
  const identity = {requestId, command}, run = commands.get(command);
  const runtime = (code: string, message: string, phase: 'arguments' | 'execute'): CommandReply => ({...identity, ok: false, error: {kind: 'runtime', failure: {code, message, phase}}});
  if (!run) return runtime('CORE_COMMAND_UNKNOWN', 'CORE_COMMAND_UNKNOWN', 'execute');
  let payload: JsonValue;
  try {payload = decodeJsonValue(bytes);} catch {return runtime('CORE_COMMAND_ARGUMENTS_INVALID', 'Core command arguments do not match the interface', 'arguments');}
  if (command === READ_CONVERSATION_BINDINGS || command === READ_CONVERSATION_BINDING_RESOLUTIONS) {
    try {decodeConversationBindingsRequest(payload);} catch {return runtime('CORE_COMMAND_ARGUMENTS_INVALID', 'Core command arguments do not match the interface', 'arguments');}
  }
  // Accepted work settles with its owner when the caller stops waiting.
  const task = new OwnedTask(async () => {
    try {return {Ok: await run(context, payload)} as const;} catch (cause) {return {Err: cause} as const;}
  });
  const outcome = await task.take();
  if ('Ok' in outcome) return {...identity, ok: true, result: {kind: 'json', bytes: encodeJsonValue(outcome.Ok)}};
  if ((command === READ_CONVERSATION_BINDINGS || command === READ_CONVERSATION_BINDING_RESOLUTIONS) && outcome.Err instanceof CatalogCommandError)
    return {...identity, ok: false, error: {kind: 'declared', bytes: encodeJsonValue(outcome.Err.toJSON())}};
  if (outcome.Err instanceof RuntimePluginError) return {...identity, ok: false, error: {kind: 'declared', bytes: encodeJsonValue(outcome.Err.toJSON())}};
  if (outcome.Err instanceof ApplicationHandleError) return runtime(outcome.Err.code, outcome.Err.message, 'execute');
  return runtime('CORE_COMMAND_UNDECLARED_FAILURE', 'Core command returned an undeclared failure', 'execute');
}
