/** Kinds of submission the selected packages provide to Agent sessions (plan 4.5, third
 * extension point). A conversation is bound to a resource of one kind, and a session of
 * that kind takes its system instructions from the package that provides it: the package
 * declares the preamble and Core appends the fragments every host shares. Without a
 * provider a kind has no instructions here; Core's own kinds name theirs where they start. */
import type {PluginSubmissionKind} from '../plugin-data/submission-kinds.mts';
import type {AppStore} from '../storage/index.mts';
import {hostInstructions} from './host-instructions.mts';

export interface SessionKindProvider extends PluginSubmissionKind {
  readonly pluginId: string;
  readonly packageKey: string;
}

export class SessionKindProviders {
  private constructor(private readonly providers: ReadonlyMap<string, SessionKindProvider>) {}

  /** One provider for each kind. A kind that more than one package claims has none and is
   * named in `conflicts`; `providers` is null when no kind has one. */
  static new(packages: readonly {readonly pluginId: string; readonly packageKey: string; readonly submissionKinds: readonly PluginSubmissionKind[]}[],
    ): {readonly providers: SessionKindProviders | null; readonly conflicts: readonly string[]} {
    const providers = new Map<string, SessionKindProvider>(), conflicts = new Set<string>();
    for (const package_ of packages) for (const kind of package_.submissionKinds) {
      if (providers.has(kind.kind)) conflicts.add(kind.kind);
      else providers.set(kind.kind, {pluginId: package_.pluginId, packageKey: package_.packageKey, ...kind});
    }
    for (const kind of conflicts) providers.delete(kind);
    return {providers: providers.size === 0 ? null : new SessionKindProviders(providers), conflicts: [...conflicts].sort()};
  }

  /** Null when no selected package provides the kind. */
  provider(kind: string): SessionKindProvider | null {return this.providers.get(kind) ?? null;}

  /** The instructions of a session of that kind: the preamble the package declared, then
   * the fragments every host shares. Null when no selected package provides the kind. */
  instructions(kind: string): string | null {const provider = this.provider(kind); return provider === null ? null : hostInstructions(provider.instructions);}
}

/** The kind of resource a conversation is bound to, as the binding stores it: Core does
 * not name the kinds itself. Null when the conversation is bound to no resource, or to
 * resources of more than one kind. */
export async function bindingKind(store: AppStore, conversation: string): Promise<string | null> {
  const guard = await store.connection();
  try {
    const rows = await guard.raw.all('select distinct resource_kind from agent_conversation_bindings where conversation_id=?1', [conversation]);
    return rows.length === 1 ? String(Object.values(rows[0]!)[0]) : null;
  } finally {await guard.close();}
}
