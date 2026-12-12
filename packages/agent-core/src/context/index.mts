// Original shared context assembly from context/mod.rs, Workbench c54f796.
import type { ContextIdentity as IdentityData, ContextFragment as FragmentData, ContextSnapshot } from './index.wire.mts';
import type { ContextText } from '../submission.mts';
import { compareRustStrings, hasControl, rustTrim, utf8Length } from '../primitives.mts';

export type ContextIdentity = IdentityData;
export type ContextFragment = FragmentData;
export type { ContextSnapshot } from './index.wire.mts';
export { ContextIdentitySerde, ContextFragmentSerde, ContextSnapshotSerde } from './index.wire.mts';
export * as accounting from './accounting.mts';
export * as checkpoint from './checkpoint.mts';
export * as checkpoint_store from './checkpoint-store.mts';
export * as compaction from './compaction.mts';
export * as compaction_hooks from './compaction-hooks.mts';
export * as compaction_strategy from './compaction-strategy.mts';
export * as remote_compaction_input from './remote-compaction-input.mts';
export * as retained_text from './retained-text.mts';
export * as text_compaction from './text-compaction.mts';
export * as token_budget from './token-budget.mts';

export class ContextError extends Error {
  constructor(readonly code: 'InvalidIdentity' | 'InvalidFragment' | 'DuplicateContributor' | 'Contributor', readonly detail?: string) {
    super(code === 'InvalidIdentity' ? 'context identity is invalid' : code === 'InvalidFragment' ? 'context fragment is invalid'
      : code === 'DuplicateContributor' ? `context contributor id is duplicated: ${detail}` : `context contributor failed: ${detail}`);
    this.name = 'ContextError';
  }
}

export function validateContextIdentity(identity: ContextIdentity): void {
  for (const value of [identity.scope, identity.document_id, identity.version]) {
    if (rustTrim(value) === '' || utf8Length(value) > 256n || hasControl(value)) {
      throw new ContextError('InvalidIdentity');
    }
  }
}
export const ContextIdentity = {
  new(scope: string, document_id: string, version: string): ContextIdentity {
    const value = {
      scope,
      document_id,
      version,
    };
    validateContextIdentity(value);
    return value;
  },
};
export const ContextFragment = {
  new(source: string, key: string, priority: number, content: string): ContextFragment {
    if (rustTrim(source) === '' || rustTrim(key) === '' || utf8Length(source) > 128n || utf8Length(key) > 256n
      || content === '' || utf8Length(content) > 8n * 1024n * 1024n || hasControl(source) || hasControl(key)) {
      throw new ContextError('InvalidFragment');
    }
    return {
      source,
      key,
      priority,
      content,
    };
  },
};

export interface ContextContributionInput {
  readonly identity: ContextIdentity;
  readonly turn_id: string;
}

export interface ContextContributor {
  id(): string;
  contribute(input: ContextContributionInput): ContextFragment[];
}

export function assembleContextText(identity: ContextIdentity, turnId: string, sources: readonly ContextText[]): ContextSnapshot {
  return assembleContext(identity, turnId, [{
      id: () => 'materialized-submission',
      contribute: () => sources.map(source => ContextFragment.new(source.kind === 'userResource' ? 'user-resource' : source.kind, source.sourceId, 0, source.text)),
    }]);
}

export function assembleContext(identity: ContextIdentity, turnId: string, contributors: readonly ContextContributor[]): ContextSnapshot {
  validateContextIdentity(identity);
  if (rustTrim(turnId) === '' || utf8Length(turnId) > 256n || hasControl(turnId)) {
    throw new ContextError('InvalidIdentity');
  }
  const input = { identity, turn_id: turnId };
  const contributorIds = new Set<string>();
  const fragments: ContextFragment[] = [];
  for (const contributor of contributors) {
    const id = contributor.id();
    if (contributorIds.has(id))
      throw new ContextError('DuplicateContributor', id);
    contributorIds.add(id);
    fragments.push(...contributor.contribute(input));
  }
  fragments.sort((a, b) => b.priority - a.priority || compareRustStrings(a.source, b.source) || compareRustStrings(a.key, b.key));
  const keys = new Set<string>();
  for (const fragment of fragments) {
    if (keys.has(fragment.key))
      throw new ContextError('InvalidFragment');
    keys.add(fragment.key);
  }
  return {
    identity: structuredClone(identity),
    turn_id: turnId,
    fragments,
  };
}
