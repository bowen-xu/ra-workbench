/** Kinds of submission the selected packages provide to Agent sessions (plan 4.5, third
 * extension point). A conversation is bound to a resource of one kind, and a session of
 * that kind takes its system instructions from the package that provides it: the package
 * declares the preamble and Core appends the fragments every host shares. The same
 * package confirms the scope of a session of its kind: Core asks its declared read
 * operation before it takes its own connection, because the operation takes the
 * connection for its own transaction. Without a provider a kind has no instructions
 * here; Core's own kinds name theirs where they start. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDeclaredError} from '../plugin-data/errors.mts';
import type {PluginSubmissionKind} from '../plugin-data/submission-kinds.mts';
import type {AppStore} from '../storage/index.mts';
import {hostInstructions} from './host-instructions.mts';

export interface SessionKindProvider extends PluginSubmissionKind {
  readonly pluginId: string;
  readonly packageKey: string;
}

/** What a package confirms about the scope of a session of its kind. */
export interface SessionScopeCheck {
  readonly conversationId: string;
  /** The resource of the conversation's binding that the session is about. */
  readonly resourceId: string;
  /** The saved submission whose scope is confirmed. A queue asks about the
   * conversation's binding alone. */
  readonly submission: {readonly requestId: string; readonly snapshotId: string} | null;
}
/** Runs the provider's operation. A failure the package declared for it reaches this
 * boundary as `PluginDeclaredError`; anything else is a failure of the plugin
 * machinery around the operation. */
export type SessionKindRunner = (call: {readonly packageKey: string; readonly capability: string; readonly operation: string; readonly payload: JsonValue}) => Promise<unknown>;
/** `unbound` when the package declared that the conversation, its resource or the
 * submission is no longer within the scope; `unavailable` for anything else. */
export class SessionKindFailure extends Error {
  constructor(readonly kind: 'unbound' | 'unavailable') {super(kind); this.name = 'SessionKindFailure';}
}

export class SessionKindProviders {
  private constructor(private readonly providers: ReadonlyMap<string, SessionKindProvider>, private readonly run: SessionKindRunner) {}

  /** One provider for each kind. A kind that more than one package claims has none and is
   * named in `conflicts`; `providers` is null when no kind has one. */
  static new(packages: readonly {readonly pluginId: string; readonly packageKey: string; readonly submissionKinds: readonly PluginSubmissionKind[]}[],
    run: SessionKindRunner): {readonly providers: SessionKindProviders | null; readonly conflicts: readonly string[]} {
    const providers = new Map<string, SessionKindProvider>(), conflicts = new Set<string>();
    for (const package_ of packages) for (const kind of package_.submissionKinds) {
      if (providers.has(kind.kind)) conflicts.add(kind.kind);
      else providers.set(kind.kind, {pluginId: package_.pluginId, packageKey: package_.packageKey, ...kind});
    }
    for (const kind of conflicts) providers.delete(kind);
    return {providers: providers.size === 0 ? null : new SessionKindProviders(providers, run), conflicts: [...conflicts].sort()};
  }

  /** Null when no selected package provides the kind. */
  provider(kind: string): SessionKindProvider | null {return this.providers.get(kind) ?? null;}

  /** The instructions of a session of that kind: the preamble the package declared, then
   * the fragments every host shares. Null when no selected package provides the kind. */
  instructions(kind: string): string | null {const provider = this.provider(kind); return provider === null ? null : hostInstructions(provider.instructions);}

  /** Asks the provider of the kind whether the session is within the scope of its kind. */
  async check(kind: string, check: SessionScopeCheck): Promise<void> {
    const provider = this.provider(kind);
    if (provider === null) throw new SessionKindFailure('unavailable');
    try {
      await this.run({packageKey: provider.packageKey, capability: provider.check.capability, operation: provider.check.operation, payload: check as unknown as JsonValue});
    } catch (cause) {throw new SessionKindFailure(cause instanceof PluginDeclaredError && cause.code === 'unbound' ? 'unbound' : 'unavailable');}
  }
}

/** The kinds under which a conversation is bound to one resource, each once; without a
 * resource, every kind it is bound under. Core does not name the kinds itself. */
export async function bindingKinds(store: AppStore, conversation: string, resource?: string): Promise<readonly string[]> {
  const guard = await store.connection();
  try {
    const rows = await guard.raw.all('select distinct resource_kind from agent_conversation_bindings where conversation_id=?1 and (?2 is null or resource_id=?2)', [conversation, resource ?? null]);
    return rows.map(row => String(Object.values(row)[0]));
  } finally {await guard.close();}
}

/** The kind of resource a conversation is bound to. Null when the conversation is bound
 * to no resource, or to resources of more than one kind. */
export async function bindingKind(store: AppStore, conversation: string): Promise<string | null> {
  const kinds = await bindingKinds(store, conversation);
  return kinds.length === 1 ? kinds[0]! : null;
}
