// Original agent/composed_tools.rs, c54f796: one exact registered tool owner across every phase.
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import type { CreateBoundConversation } from '@research-assistant/agent-core/conversation';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from '@research-assistant/agent-core/runner';

type Names = Map<string | null, Set<string>>;

function names(definitions: Iterable<ToolDefinition>): Names {
  const result: Names = new Map();
  for (const definition of definitions) {
    let group = result.get(definition.namespace);
    if (group === undefined) {
      group = new Set();
      result.set(definition.namespace, group);
    }
    group.add(definition.name);
  }
  return result;
}
const contains = (registered: Names, namespace: string | null, name: string): boolean => registered.get(namespace)?.has(name) ?? false;

export class ComposedToolExecutor extends ToolExecutor {
  private readonly primaryNames: Names;
  private readonly fallbackNames: Names;
  constructor(readonly primary: ToolExecutor, primaryDefinitions: Iterable<ToolDefinition>, readonly fallback: ToolExecutor | null, fallbackDefinitions: Iterable<ToolDefinition>) {
    super();
    this.primaryNames = names(primaryDefinitions);
    this.fallbackNames = names(fallbackDefinitions);
  }
  static new(primary: ToolExecutor, primaryDefinitions: Iterable<ToolDefinition>, fallback: ToolExecutor | null, fallbackDefinitions: Iterable<ToolDefinition>): ComposedToolExecutor {
    return new ComposedToolExecutor(primary, primaryDefinitions, fallback, fallbackDefinitions);
  }
  private select(call: ToolCall): ToolExecutor {
    let owner: ToolExecutor;
    if (contains(this.primaryNames, call.namespace, call.name)) {
      owner = this.primary;
    } else if (contains(this.fallbackNames, call.namespace, call.name)) {
      if (this.fallback === null)
        throw new RunError('ToolRejected');
      owner = this.fallback;
    } else {
      throw new RunError('ToolNotFound');
    }
    if (call.namespace !== null && owner.resolveQualifiedName(call.namespace, call.name) !== ToolNameResolution.Registered) {
      throw new RunError('ToolNotFound');
    }
    return owner;
  }
  override childCreationIntent(call: ToolCall): CreateBoundConversation | null {
    let owner;
    try {
      owner = this.select(call);
    } catch {
      return null;
    }
    return owner.childCreationIntent(call);
  }
  override resolveName(name: string): ToolNameResolution {
    return this.resolveQualifiedName(null, name);
  }
  override resolveQualifiedName(namespace: string | null, name: string): ToolNameResolution {
    let owner: ToolExecutor | null;
    if (contains(this.primaryNames, namespace, name)) {
      owner = this.primary;
    } else if (contains(this.fallbackNames, namespace, name)) {
      owner = this.fallback;
    } else {
      return ToolNameResolution.NotFound;
    }
    if (owner === null)
      return ToolNameResolution.Unspecified;
    const status = owner.resolveQualifiedName(namespace, name);
    return status === ToolNameResolution.Unspecified && namespace === null ? ToolNameResolution.Registered : status;
  }
  override async cancelPending(call: ToolCall): Promise<void> {
    return this.select(call).cancelPending(call);
  }
  override supportsParallel(call: ToolCall): boolean {
    let owner;
    try {
      owner = this.select(call);
    } catch {
      return false;
    }
    return owner.supportsParallel(call);
  }
  override cancellationSafeToDrop(call: ToolCall): boolean {
    let owner;
    try {
      owner = this.select(call);
    } catch {
      return false;
    }
    return owner.cancellationSafeToDrop(call);
  }
  override requiresResultReceipt(call: ToolCall): boolean {
    let owner;
    try {
      owner = this.select(call);
    } catch {
      return true;
    }
    return owner.requiresResultReceipt(call);
  }
  override async finalizationCall(): Promise<ToolCall | null> {
    const call = await this.primary.finalizationCall();
    if (call !== null)
      return call;
    return this.fallback === null ? null : this.fallback.finalizationCall();
  }
  override async releaseForFinalization(): Promise<boolean> {
    const primary = await this.primary.releaseForFinalization();
    return this.fallback === null ? primary : await this.fallback.releaseForFinalization() || primary;
  }
  override validate(call: ToolCall): void | Promise<void> {
    return this.select(call).validate(call);
  }
  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    return this.select(call).authorizeAndExecute(call, signal);
  }
  override async resultCommitted(call: ToolCall): Promise<void> {
    return this.select(call).resultCommitted(call);
  }
}

export class RejectingToolExecutor extends ToolExecutor {
  override resolveName(_name: string): ToolNameResolution {
    return ToolNameResolution.NotFound;
  }
  override validate(_call: ToolCall): never {
    throw new RunError('ToolRejected');
  }
  override async authorizeAndExecute(_call: ToolCall): Promise<ToolOutput> {
    throw new RunError('ToolRejected');
  }
}
