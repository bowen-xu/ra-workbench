/** Sources a package provides, read for a tool call (plan 4.5). The call selects
 * its sources; each one whose kind a package provides is read by that package's
 * operation before Core takes its connection, because the operation takes the
 * connection for its own transaction. Core then evaluates the call as it does for
 * any source: the same window, search and budget, over the text the package
 * stated. A failure of a read is an error result for the model, as a refused
 * source read always was; the turn goes on. */
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { checkModelSignal, type ToolCall } from '@research-assistant/agent-core/model';
import { RunError, type ToolOutput } from '@research-assistant/agent-core/runner';
import type { ContextText } from '@research-assistant/agent-core/submission';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { PluginDataError, PluginDeclaredError } from '../../../plugin-data/errors.mts';
import { Error } from '../error.mts';
import type { Resource } from '../sources/contracts.mts';
import type { ContextSourceProvider } from '../source-providers.mts';
import { contextOutput, type Entry, type ResourceTools } from '../resource-tools.mts';

export type ProvidedEntry = readonly [entry: Entry, provider: ContextSourceProvider];
const MACHINERY = '读取这个来源的插件后台没有完成读取。';
/** The entries this call selects whose kind a selected package reads: a provider
 * that declares only questions (plan 6.5) leaves the content read to Core. */
export async function providedEntries(tools: ResourceTools, call: ToolCall, signal?: AbortSignal): Promise<readonly ProvidedEntry[]> {
  const providers = tools.store.contextSourceProviders();
  if (providers === null)
    return [];
  const labels = await tools.labelsFor(call, signal);
  const inventories = await tools.inventoriesFor(signal);
  const ownership = await tools.ownershipFor(signal);
  const guard = await tools.store.connection();
  try {
    const selected = await tools.selectedEntries(guard.raw, call, labels, inventories, ownership);
    return selected.flatMap(entry => {
      if (entry.resource === null)
        return [];
      const provider = providers.provider(entry.resource.kind);
      if (provider === null || provider.operation === undefined)
        return [];
      const pair: ProvidedEntry = [entry, provider];
      return [pair];
    });
  } finally {
    await guard.close();
  }
}
/** A source a package could not read. `output` is what the model is told. */
export class SourceReadStopped extends globalThis.Error {
  constructor(readonly output: ToolOutput) {
    super('context_source_unavailable');
  }
}

export function stoppedOutput(cause: unknown): ToolOutput | null {
  return cause instanceof SourceReadStopped ? cause.output : null;
}
/** Reads the provided entries of the call through their packages. The identity of
 * each entry is the one the session's context froze; a package names its own source
 * only for its own use. The texts are keyed by that identity, which is unique in a
 * context; the entries of a later selection are new objects. */
export async function readProvided(tools: ResourceTools, call: ToolCall, entries: readonly ProvidedEntry[], signal?: AbortSignal): Promise<ReadonlyMap<string, ContextText>> {
  const providers = tools.store.contextSourceProviders();
  const texts = new Map<string, ContextText>();
  for (const [entry, provider] of entries) {
    checkModelSignal(signal);
    const resource = entry.resource;
    if (providers === null || resource === null)
      continue;
    try {
      texts.set(entry.identity.sourceId, { ...await providers.read(resource, signal), sourceId: entry.identity.sourceId });
    } catch (cause) {
      checkModelSignal(signal);
      // A read is rolled back or never started; an unconfirmed one leaves the connection fenced.
      if (cause instanceof PluginDataError && cause.outcome === 'unknown') {
        throw new RunError('ToolOutcomeUnknown');
      }
      throw new SourceReadStopped(sourceUnavailable(cause, provider, resource, tools.record, call));
    }
  }
  return texts;
}

export async function runtimeSourceRead(this: ResourceTools, call: ToolCall, signal?: AbortSignal): Promise<ToolOutput | null> {
  if (!['research_read_source', 'research_search_sources'].includes(call.name)) {
    return null;
  }
  if (call.name === 'research_read_source' && isJsonObject(call.arguments) && call.arguments.view === 'structured') {
    return null;
  }
  // A selection that fails is reported by the ordinary read below, as it was.
  let provided: readonly ProvidedEntry[];
  try {
    provided = await providedEntries(this, call, signal);
  } catch {
    checkModelSignal(signal);
    return null;
  }
  if (provided.length === 0)
    return null;
  let texts: ReadonlyMap<string, ContextText>;
  try {
    texts = await readProvided(this, call, provided, signal);
  } catch (cause) {
    const output = stoppedOutput(cause);
    if (output !== null)
      return output;
    throw cause;
  }
  checkModelSignal(signal);
  const labels = await this.labelsFor(call, signal);
  const inventories = await this.inventoriesFor(signal);
  const ownership = await this.ownershipFor(signal);
  const descriptors = await this.descriptorsFor(call, labels, inventories, ownership, signal);
  const guard = await this.store.connection();
  try {
    const value = await this.evaluateWith(guard.raw, call, async (db, entry, doclingOptions) => {
      const text = texts.get(entry.identity.sourceId);
      if (text !== undefined)
        return text;
      if (entry.resource !== null && this.store.contextSourceProviders()?.provider(entry.resource.kind)?.operation !== undefined) {
        throw new Error('SourceUnavailable');
      }
      return this.read(db, entry, inventories, descriptors, labels, ownership, doclingOptions);
    }, labels, inventories, ownership);
    checkModelSignal(signal);
    return contextOutput({ ok: true, value });
  } catch (cause) {
    checkModelSignal(signal);
    if (cause instanceof Error)
      return contextOutput({ ok: false, error: cause });
    throw new RunError('ToolUnavailable');
  } finally {
    await guard.close();
  }
}
/** What the model is told: the failure the package declared for the read, or the
 * failure of the plugin machinery around the operation. */
function sourceUnavailable(cause: unknown, provider: ContextSourceProvider, resource: Resource, record: ResourceTools['record'], call: ToolCall): ToolOutput {
  const declared = cause instanceof PluginDeclaredError ? cause : null;
  const machinery = cause instanceof PluginDataError ? cause : null;
  const details = declared?.details ?? machinery?.details ?? {};
  const value: JsonValue = {
    error: 'context_source_unavailable',
    message: declared?.message ?? MACHINERY,
    requestId: record.request_id,
    turnId: record.turn_id,
    callId: call.callId,
    source: {
      kind: resource.kind,
      resourceId: resource.resourceId,
      pluginId: provider.pluginId,
      code: declared?.code ?? machinery?.code ?? 'context_source_invalid',
      ...(Object.keys(details).length === 0 ? {} : { details: { ...details } }),
    },
  };
  return {
    content: new TextDecoder().decode(encodeCanonicalJsonValue(value)),
    is_error: true,
  };
}
