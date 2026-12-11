/** Context sources a package reads on demand for Agent sessions (plan 4.5, second
 * extension point). A session's context names its sources by kind. When a tool
 * needs the current content of a source whose kind a selected package provides,
 * Core asks that package's declared read operation instead of reading the source
 * itself: one operation per source, outside Core's connection, because the
 * operation takes the connection for its own transaction. Core keeps the selection
 * of the sources, the tool's windowing, search and budget, cancellation and the
 * record of the call; the package owns what a source of that kind is and what its
 * current content is. Without a provider a kind is read as Core always read it. */
import { ContextTextSerde, type ContextText } from '@research-assistant/agent-core/submission';
import { encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { PluginContextSource } from '../../plugin-data/context-sources.mts';
import type { Resource } from './sources/contracts.mts';
import type { PluginReadScope } from '../../plugin-data/read-scope.mts';

export interface ContextSourceProvider extends PluginContextSource {
  readonly pluginId: string;
  readonly packageKey: string;
}

export interface ContextSourceRead {
  readonly provider: ContextSourceProvider;
  readonly resource: Resource;
  /** A named question of the kind (plan 6.5): the payload rides `request` instead
   * of the resource, and the operation is the declared one for the question. */
  readonly question?: JsonValue;
  readonly signal?: AbortSignal;
}
/** Runs the provider's operation. A failure the package declared for it reaches
 * this boundary as `PluginDeclaredError`; anything else is a failure of the plugin
 * machinery. */
export type ContextSourceRunner = (read: ContextSourceRead) => Promise<unknown>;
export type ContextQuestionScopeRunner = <Value>(provider: ContextSourceProvider, use: (scope: PluginReadScope) => Promise<Value>) => Promise<Value>;
/** The questions an entry of `agent.contextSources` may declare beside the content
 * read (plan 6.5): directory, search, label and inventory. */
export type ContextQuestion = 'directory' | 'search' | 'label' | 'inventory' | 'memberOwner' | 'noteOwners' | 'descriptor' | 'ownerNotes' | 'structuredView';

export class ContextSourceProviders {
  /** Optional internal capability: ordinary injected read runners need not
   * support borrowing the provider on a Core-owned transaction. */
  readonly withQuestionScope?: <Value>(kind: string, name: ContextQuestion, use: (scope: PluginReadScope) => Promise<Value>) => Promise<Value>;
  private constructor(private readonly providers: ReadonlyMap<string, ContextSourceProvider>, private readonly run: ContextSourceRunner, scoped?: ContextQuestionScopeRunner) {
    if (scoped !== undefined) {
      this.withQuestionScope = (kind, name, use) => scoped(this.questionProvider(kind, name), use);
    }
  }
  /** One provider for each kind. A kind that more than one package claims is left
   * to Core and named in `conflicts`; `providers` is null when no kind has one. */
  static new(packages: readonly {
    readonly pluginId: string;
    readonly packageKey: string;
    readonly contextSources: readonly PluginContextSource[];
  }[], run: ContextSourceRunner, scoped?: ContextQuestionScopeRunner): {
    readonly providers: ContextSourceProviders | null;
    readonly conflicts: readonly string[];
  } {
    const providers = new Map<string, ContextSourceProvider>();
    const conflicts = new Set<string>();
    for (const package_ of packages) {
      for (const source of package_.contextSources) {
        if (providers.has(source.kind)) {
          conflicts.add(source.kind);
        } else {
          providers.set(source.kind, {
            pluginId: package_.pluginId,
            packageKey: package_.packageKey,
            ...source,
          });
        }
      }
    }
    for (const kind of conflicts)
      providers.delete(kind);
    return {
      providers: providers.size === 0 ? null : new ContextSourceProviders(providers, run, scoped),
      conflicts: [...conflicts].sort(),
    };
  }
  /** Null when no selected package provides the kind. */
  provider(kind: string): ContextSourceProvider | null {
    return this.providers.get(kind) ?? null;
  }
  /** Registered resource kinds provided by active packages. */
  kinds(): readonly string[] {
    return [...this.providers.keys()];
  }
  /** Returns the unique kind whose provider declares the named question, or null. */
  findByQuestion(name: ContextQuestion): string | null {
    const matches: string[] = [];
    for (const [kind, provider] of this.providers) {
      if (provider[name] !== undefined)
        matches.push(kind);
    }
    return matches.length === 1 ? matches[0]! : null;
  }
  /** The current content of one source as its provider states it. The answer has
   * the shape of a context source, or the provider's machinery has failed. */
  async read(resource: Resource, signal?: AbortSignal): Promise<ContextText> {
    const provider = this.provider(resource.kind);
    if (provider === null || provider.operation === undefined || provider.capability === undefined) {
      throw new Error('SourceUnavailable');
    }
    const value = await this.run({
      provider,
      resource,
      ...(signal === undefined ? {} : { signal }),
    });
    return ContextTextSerde.decode(encodeCanonicalJsonValue(value as JsonValue));
  }
  /** A named question of the kind, answered by the declared operation on the
   * package's own connection. Refused when the kind's provider declares none. */
  async question(kind: string, name: ContextQuestion, payload: JsonValue, signal?: AbortSignal): Promise<unknown> {
    const asked = this.questionProvider(kind, name);
    const resource = { kind: asked.kind, resourceId: '' } as unknown as Resource;
    return await this.run({
      provider: asked,
      resource,
      question: payload,
      ...(signal === undefined ? {} : { signal }),
    });
  }
  private questionProvider(kind: string, name: ContextQuestion): ContextSourceProvider {
    const provider = this.provider(kind);
    if (provider === null)
      throw new Error('SourceUnavailable');
    // The entry carries one operation per question; the content read is not asked.
    const operation = provider[name];
    const capability = provider[`${name}Capability`];
    if (operation === undefined || capability === undefined) {
      throw new Error('SourceUnavailable');
    }
    return {
      ...provider,
      operation,
      capability,
    };
  }
}
