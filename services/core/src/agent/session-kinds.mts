/** Kinds of submission the selected packages provide to Agent sessions (plan 4.5, third
 * extension point). A conversation is bound to a resource of one kind, and a session of
 * that kind takes its system instructions from the package that provides it: the package
 * declares the preamble and Core appends the fragments every host shares. The same
 * package confirms the scope of a session of its kind: Core asks its declared read
 * operation before it takes its own connection, because the operation takes the
 * connection for its own transaction. A kind may also have the package prepare its
 * submissions in a transaction of its own, settling Core's records through the
 * `core.agent-sessions` participant. Without a provider a kind has no instructions
 * here; Core's own kinds name theirs where they start. */
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { PluginDeclaredError } from '../plugin-data/errors.mts';
import type { PluginSubmissionKind, PluginWorkspaceBuildSpec } from '../plugin-data/submission-kinds.mts';
import { PluginTools, type PluginToolExecutionContext, type PluginToolSessionContext } from './plugin-tools.mts';
import type { AppStore } from '../storage/index.mts';
import { hostInstructions } from './host-instructions.mts';
import { coreBindingTargetQuery } from './binding-kinds.mts';
import type { ContextSourceProviders } from './context-session/source-providers.mts';
import { findNoteOwnersKind, observeNotePageSourced, observeReadingBlockPage } from '../notes/linked-source-questions.mts';
import type { Scope } from './kind-submission/scope.mts';
import type { PreparationObservations } from './context-session/label-questions.mts';

export interface SessionKindProvider extends PluginSubmissionKind {
  readonly pluginId: string;
  readonly packageKey: string;
}
/** What a package confirms about the scope of a session of its kind: that the
 * conversation is its to run — bound to the resource, the resource usable — and with a
 * submission that the submission belongs to it. A queue asks about the conversation's
 * binding alone. `scope` is the scope the caller claims for the saved submission, as the
 * package that provides the kind understands it (`kind-submission/scope.mts`); the package
 * decides whether the submission was saved under it. */
export interface SessionScopeCheck {
  readonly conversationId: string;
  /** The resource of the conversation's binding that the session is about. */
  readonly resourceId: string;
  /** The saved submission whose scope is confirmed, and the scope claimed for it. */
  readonly submission: {
    readonly requestId: string;
    readonly scope: Scope;
  } | null;
}
/** What Core asks before a conversation is bound to a resource of a kind a package
 * provides: there is no conversation yet, only the resource the binding would name. The
 * package answers whether a session of its kind may be bound to it. */
export interface SessionBindingTarget {
  readonly conversationId: null;
  readonly resourceId: string;
  readonly submission: null;
}
/** What Core asks before work it already admitted on a resource of a kind a package
 * provides continues on it — a change set applied, rolled back or undone, a delivery
 * settled. No conversation is named: the conversation that asked for the work may be
 * archived or unbound by then. `admitted` tells the package that the work was admitted,
 * so the resource must still be able to carry it, and not merely exist. */
export interface SessionAdmittedTarget {
  readonly conversationId: null;
  readonly resourceId: string;
  readonly submission: null;
  readonly admitted: true;
}
/** Runs the provider's operation. A failure the package declared for it reaches this
 * boundary as `PluginDeclaredError`; anything else is a failure of the plugin
 * machinery around the operation. */
export type SessionKindRunner = (call: {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly payload: JsonValue;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
  readonly preparationObservations?: PreparationObservations;
}) => Promise<unknown>;
/** What Core states when it asks the provider of a kind to prepare a submission, or to
 * tell whether one is prepared. `request` is Core's request as the package reads it;
 * `receipt` is the identity of the preparation's receipt as Core computed it, which the
 * package settles through the participant; `host` is the host's part of the record — a
 * submission input without sources — and is given only when preparing. */
export interface SessionPreparation {
  readonly conversationId: string;
  readonly requestId: string;
  readonly receipt: {
    readonly kind: string;
    readonly version: number;
    readonly fingerprint: string;
  };
  readonly expectedEpoch: string | null;
  readonly request: JsonValue;
  readonly host?: JsonValue;
  /** The configuration of the host's own configuration directory — the user layer of the
   * resolution chain, which the package cannot read and the host freezes for it. */
  readonly userLayer?: JsonValue;
}
/** A preparation the package settled in Core's records: the epoch and the materialized
 * position of its receipt. `receipt` is false when nothing is settled under the identity.
 * A preparation states `replayed` true when it found the request prepared already, by
 * its receipt, instead of preparing it. */
export interface SettledPreparation {
  readonly epoch: string;
  readonly sqlFence: string;
  readonly receipt: boolean;
  readonly replayed?: boolean;
}
/** `unbound` when the package declared that the conversation, its resource or the
 * submission is no longer within the scope; `unavailable` for anything else. */
export class SessionKindFailure extends Error {
  constructor(readonly kind: 'unbound' | 'unavailable') {
    super(kind);
    this.name = 'SessionKindFailure';
  }
}

export class SessionKindProviders {
  private constructor(private readonly providers: ReadonlyMap<string, SessionKindProvider>, private readonly run: SessionKindRunner) { }
  /** One provider for each kind. A kind that more than one package claims has none and is
   * named in `conflicts`; `providers` is null when no kind has one. */
  static new(packages: readonly {
    readonly pluginId: string;
    readonly packageKey: string;
    readonly submissionKinds: readonly PluginSubmissionKind[];
  }[], run: SessionKindRunner): {
    readonly providers: SessionKindProviders | null;
    readonly conflicts: readonly string[];
  } {
    const providers = new Map<string, SessionKindProvider>();
    const conflicts = new Set<string>();
    for (const package_ of packages) {
      for (const kind of package_.submissionKinds) {
        if (providers.has(kind.kind)) {
          conflicts.add(kind.kind);
        } else {
          providers.set(kind.kind, {
            pluginId: package_.pluginId,
            packageKey: package_.packageKey,
            ...kind,
          });
        }
      }
    }
    for (const kind of conflicts)
      providers.delete(kind);
    return {
      providers: providers.size === 0 ? null : new SessionKindProviders(providers, run),
      conflicts: [...conflicts].sort(),
    };
  }
  /** Null when no selected package provides the kind. */
  provider(kind: string): SessionKindProvider | null {
    return this.providers.get(kind) ?? null;
  }
  /** All session kinds provided by selected packages. */
  kinds(): readonly string[] {
    return [...this.providers.keys()];
  }
  /** The same providers with one more, run by its own runner. A kind the added package claims that another
   * package provides here has none afterwards, as in `new`. */
  with(provider: SessionKindProvider, run: SessionKindRunner): SessionKindProviders {
    const providers = new Map(this.providers);
    if (providers.has(provider.kind)) {
      providers.delete(provider.kind);
    } else {
      providers.set(provider.kind, provider);
    }
    return new SessionKindProviders(providers, call => call.packageKey === provider.packageKey ? run(call) : this.run(call));
  }
  /** The instructions of a session of that kind: the preamble the package declared, then
   * the fragments every host shares. Null when no selected package provides the kind. */
  instructions(kind: string): string | null {
    const provider = this.provider(kind);
    return provider === null ? null : hostInstructions(provider.instructions);
  }
  /** Asks the provider of the kind whether the session is within the scope of its kind;
   * with no conversation, whether a conversation may be bound to a resource of it, or
   * whether work already admitted on the resource may continue on it. */
  async check(kind: string, check: SessionScopeCheck | SessionBindingTarget | SessionAdmittedTarget): Promise<void> {
    const provider = this.provider(kind);
    if (provider === null)
      throw new SessionKindFailure('unavailable');
    try {
      await this.run({
        packageKey: provider.packageKey,
        capability: provider.check.capability,
        operation: provider.check.operation,
        payload: check as unknown as JsonValue,
      });
    } catch (cause) {
      throw new SessionKindFailure(cause instanceof PluginDeclaredError && cause.code === 'unbound' ? 'unbound' : 'unavailable');
    }
  }
  private preparation(kind: string): {
    readonly provider: SessionKindProvider;
    readonly prepare: NonNullable<PluginSubmissionKind['prepare']>;
  } {
    const provider = this.provider(kind);
    if (provider === null || provider.prepare === undefined) {
      throw new SessionKindFailure('unavailable');
    }
    return { provider, prepare: provider.prepare };
  }
  /** Asks the provider of the kind whether a submission is prepared under a request. The
   * operation reads; it settles nothing. */
  lookup(kind: string, preparation: SessionPreparation): Promise<SettledPreparation> {
    const { provider, prepare } = this.preparation(kind);
    return this.run({
      packageKey: provider.packageKey,
      capability: prepare.lookup.capability,
      operation: prepare.lookup.name,
      payload: preparation as unknown as JsonValue,
    }) as Promise<SettledPreparation>;
  }
  /** Asks the provider of the kind to prepare the submission, or to find it prepared.
   * The request identity identifies the operation, so a retry of a request whose outcome
   * is unknown settles once. Failures reach the caller as the package declared them
   * (`PluginDeclaredError`) or as failures of the plugin machinery. */
  prepare(kind: string, preparation: SessionPreparation, observations?: PreparationObservations): Promise<SettledPreparation> {
    const { provider, prepare } = this.preparation(kind);
    return this.run({
      packageKey: provider.packageKey,
      capability: prepare.operation.capability,
      operation: prepare.operation.name,
      payload: preparation as unknown as JsonValue,
      requestId: preparation.requestId,
      ...(observations === undefined ? {} : { preparationObservations: observations }),
    }) as Promise<SettledPreparation>;
  }
  /** Session-scoped tools declared by the package that provides `kind`.
   * Returns null when the kind has no provider or declares no session tools. */
  sessionTools(kind: string, session: PluginToolSessionContext, executionContext?: PluginToolExecutionContext): PluginTools | null {
    const provider = this.provider(kind);
    if (provider === null || provider.tools === undefined || provider.tools.length === 0) {
      return null;
    }
    return PluginTools.new({
      pluginId: provider.pluginId,
      packageKey: provider.packageKey,
      agentTools: provider.tools,
    }, call => this.run(call) as Promise<JsonValue>, session, executionContext);
  }
  /** Sandboxed workspace build specification declared by the package that provides `kind`. */
  workspaceBuild(kind: string): {
    readonly provider: SessionKindProvider;
    readonly spec: PluginWorkspaceBuildSpec;
    readonly run: SessionKindRunner;
  } | null {
    const provider = this.provider(kind);
    if (provider === null || provider.workspaceBuild === undefined)
      return null;
    return {
      provider,
      spec: provider.workspaceBuild,
      run: this.run,
    };
  }
}
/** Whether a conversation may be bound to a resource of a kind a package provides: the
 * package's answer, asked before Core takes its own connection, as the scope of a session
 * is. Core's own kinds are looked up in their tables inside Core's transaction instead,
 * and answer false. A kind that no selected package provides cannot be bound. */
export async function confirmBindingTarget(providers: SessionKindProviders | null, binding: {
  readonly kind: string;
  readonly resourceId: string;
}, contextSources?: ContextSourceProviders | null): Promise<boolean> {
  if (coreBindingTargetQuery(binding.kind) !== undefined) {
    const sources = contextSources ?? null;
    if (findNoteOwnersKind(sources) === undefined)
      return false;
    if (binding.kind === 'note') {
      let isSourced: boolean | undefined;
      try {
        isSourced = await observeNotePageSourced(sources, binding.resourceId);
      } catch {
        throw new SessionKindFailure('unavailable');
      }
      if (isSourced === undefined)
        return false;
      if (isSourced)
        throw new SessionKindFailure('unbound');
      return true;
    }
    if (binding.kind === 'readingNote') {
      let observed: {
        readonly pageId: string | null;
      } | undefined;
      try {
        observed = await observeReadingBlockPage(sources, binding.resourceId);
      } catch {
        throw new SessionKindFailure('unavailable');
      }
      if (observed === undefined)
        return false;
      if (observed.pageId === null)
        throw new SessionKindFailure('unbound');
      return true;
    }
    return false;
  }
  if (providers === null || providers.provider(binding.kind) === null) {
    throw new SessionKindFailure('unavailable');
  }
  await providers.check(binding.kind, {
    conversationId: null,
    resourceId: binding.resourceId,
    submission: null,
  });
  return true;
}
/** The kinds under which a conversation is bound to one resource, each once; without a
 * resource, every kind it is bound under. Core does not name the kinds itself. */
export async function bindingKinds(store: AppStore, conversation: string, resource?: string): Promise<readonly string[]> {
  const guard = await store.connection();
  try {
    const rows = await guard.raw.all('select distinct resource_kind from agent_conversation_bindings where conversation_id=?1 and (?2 is null or resource_id=?2)', [conversation, resource ?? null]);
    return rows.map(row => String(Object.values(row)[0]));
  } finally {
    await guard.close();
  }
}
/** The kind of resource a conversation is bound to. Null when the conversation is bound
 * to no resource, or to resources of more than one kind. */
export async function bindingKind(store: AppStore, conversation: string): Promise<string | null> {
  const kinds = await bindingKinds(store, conversation);
  return kinds.length === 1 ? kinds[0]! : null;
}
