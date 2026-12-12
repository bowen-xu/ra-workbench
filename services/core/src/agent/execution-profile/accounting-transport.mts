// Original execution_profile/accounting_transport.rs, c54f796. Frozen policy decorates the exact native wire transport.
import { ModelTransport, ModelError, checkModelSignal, type ModelRequest, type ModelCapabilities } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { accounting, compaction_strategy, token_budget, checkpoint } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { SqliteContextPolicy } from '../repository/context-policy.mts';
import type { ModelHistory } from './model-transition.mts';

export class AccountingTransport extends ModelTransport {
  constructor(readonly policy: SqliteContextPolicy, readonly history: ModelHistory | null, readonly inner: ModelTransport, readonly accounting: accounting.ContextAccounting, readonly strategy: compaction_strategy.CompactionStrategy, readonly token_budget: token_budget.TokenBudgetPolicy | null) {
    super();
  }
  static new(policy: SqliteContextPolicy, history: ModelHistory | null, inner: ModelTransport, accounting: accounting.ContextAccounting, strategy: compaction_strategy.CompactionStrategy, tokenBudget: token_budget.TokenBudgetPolicy | null) {
    return new AccountingTransport(policy, history, inner, accounting, strategy, tokenBudget);
  }
  override toolOutputPolicy() {
    return this.policy.toolOutputPolicy();
  }
  override async preTurnCompaction(turn: string, model: ModelIdentity, active: bigint | null, signal?: AbortSignal) {
    checkModelSignal(signal);
    if (this.strategy.binding().kind === 'reset_window')
      return null;
    return this.history === null ? null : this.history.select(this.policy, turn, model, active, signal);
  }
  override prepareContextPolicy(signal?: AbortSignal) {
    return this.policy.prepare(signal);
  }
  override authorizeRequest(request: ModelRequest, signal?: AbortSignal) {
    return this.inner.authorizeRequest(request, signal);
  }
  override preparedCompactionStrategy() {
    return this.strategy;
  }
  override supportsCompactionKind(kind: compaction_strategy.CompactionKind) {
    return this.inner.supportsCompactionKind(kind);
  }
  override async validateCompactionWindow(saved: checkpoint.ContextCheckpoint, request: ModelRequest, signal?: AbortSignal) {
    checkModelSignal(signal);
    if (!ownedValueEqual(request.model, this.accounting.model) || !this.strategy.acceptsBinding(saved.binding)) {
      throw new ModelError('UnsupportedCapability');
    }
    const consuming = {
      ...structuredClone(saved),
      binding: { ...structuredClone(saved.binding), model: structuredClone(request.model) },
    };
    return this.inner.validateCompactionWindow(consuming, request, signal);
  }
  capabilities(): ModelCapabilities {
    return this.inner.capabilities();
  }
  override supportsNamespaceTools() {
    return this.inner.supportsNamespaceTools();
  }
  override tokenBudgetPolicy() {
    return this.token_budget;
  }
  override contextAccounting() {
    return this.accounting;
  }
  override startTextCompaction(request: ModelRequest, signal?: AbortSignal) {
    return this.inner.startTextCompaction(request, signal);
  }
  start(request: ModelRequest, signal?: AbortSignal) {
    return this.inner.start(request, signal);
  }
}
