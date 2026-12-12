// Adapted from OpenAI Codex core/src/tools/registry.rs at
// e363b08c9175ac1cbe5893615dd2cb9ddf95043b (Apache-2.0).
// Original Research Assistant adaptation, Workbench c54f796: frozen schemas and
// exact executor ownership, without Codex-specific product hooks or telemetry.
import type { ToolCall, ToolDefinition } from './model/types.mts';
import type { CreateBoundConversation } from './conversation/index.mts';
import { RunError, ToolExecutor, ToolNameResolution, type ToolOutput } from './runner/index.mts';
import { rustTrim } from './primitives.mts';

export class ToolRegistryError extends Error {
  readonly code: 'InvalidDefinition' | 'DuplicateName';
  readonly toolName: string | null;
  constructor(code: 'InvalidDefinition' | 'DuplicateName', name: string | null = null) {
    super(code === 'InvalidDefinition' ? 'tool definition is invalid' : `tool ${name} is already registered`);
    this.name = 'ToolRegistryError';
    this.code = code;
    this.toolName = name;
  }
}

export class ToolRegistration {
  readonly definitions: readonly ToolDefinition[];
  readonly executor: ToolExecutor;
  constructor(definitions: readonly ToolDefinition[], executor: ToolExecutor) {
    this.definitions = structuredClone(definitions);
    this.executor = executor;
  }
  static new(definitions: readonly ToolDefinition[], executor: ToolExecutor): ToolRegistration {
    return new ToolRegistration(definitions, executor);
  }
}

export class OwnedToolRegistration {
  #definitions: readonly ToolDefinition[];
  #executor: ToolExecutor;
  constructor(definitions: readonly ToolDefinition[], executor: ToolExecutor) {
    this.#definitions = structuredClone(definitions);
    this.#executor = executor;
  }
  static new(definitions: readonly ToolDefinition[], executor: ToolExecutor): OwnedToolRegistration {
    return new OwnedToolRegistration(definitions, executor);
  }
  intoParts(): [readonly ToolDefinition[], ToolExecutor] {
    return [this.#definitions, this.#executor];
  }
  borrowed(): ToolRegistration {
    return ToolRegistration.new(this.#definitions, this.#executor);
  }
  clone(): OwnedToolRegistration {
    return new OwnedToolRegistration(this.#definitions, this.#executor);
  }
}

function identity(namespace: string | null, name: string): string {
  return JSON.stringify([namespace, name]);
}

function isObject(value: ToolDefinition['parameters']): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** Per-run registry. A namespace is a distinct identity, including Some(""). */
export class ToolRegistry extends ToolExecutor {
  #definitions: ToolDefinition[];
  #executors: Map<string, ToolExecutor>;
  #owners: ToolExecutor[];
  private constructor(definitions: ToolDefinition[], executors: Map<string, ToolExecutor>, owners: ToolExecutor[]) {
    super();
    this.#definitions = definitions;
    this.#executors = executors;
    this.#owners = owners;
  }
  static fromRegistrations(registrations: Iterable<ToolRegistration>): ToolRegistry {
    const definitions: ToolDefinition[] = [];
    const executors = new Map<string, ToolExecutor>();
    const owners: ToolExecutor[] = [];
    for (const registration of registrations) {
      owners.push(registration.executor);
      for (const definition of registration.definitions) {
        if (rustTrim(definition.name) === '' || !isObject(definition.parameters)) {
          throw new ToolRegistryError('InvalidDefinition');
        }
        const key = identity(definition.namespace, definition.name);
        if (executors.has(key)) {
          throw new ToolRegistryError('DuplicateName', definition.name);
        }
        executors.set(key, registration.executor);
        definitions.push(structuredClone(definition));
      }
    }
    return new ToolRegistry(definitions, executors, owners);
  }
  definitions(): readonly ToolDefinition[] {
    return this.#definitions;
  }
  #executor(namespace: string | null, name: string): ToolExecutor {
    const executor = this.#executors.get(identity(namespace, name));
    if (executor === undefined)
      throw new RunError('ToolNotFound');
    return executor;
  }
  #executorForCall(call: ToolCall): ToolExecutor {
    const owner = this.#executor(call.namespace, call.name);
    if (call.namespace !== null && owner.resolveQualifiedName(call.namespace, call.name) !== ToolNameResolution.Registered) {
      throw new RunError('ToolNotFound');
    }
    return owner;
  }
  override resolveName(name: string): ToolNameResolution {
    return this.resolveQualifiedName(null, name);
  }
  override resolveQualifiedName(namespace: string | null, name: string): ToolNameResolution {
    const owner = this.#executors.get(identity(namespace, name));
    if (owner === undefined)
      return ToolNameResolution.NotFound;
    const status = owner.resolveQualifiedName(namespace, name);
    return status === ToolNameResolution.Unspecified && namespace === null ? ToolNameResolution.Registered : status;
  }
  override supportsParallel(call: ToolCall): boolean {
    try {
      return this.#executorForCall(call).supportsParallel(call);
    } catch (error) {
      if (error instanceof RunError)
        return false;
      throw error;
    }
  }
  override cancellationSafeToDrop(call: ToolCall): boolean {
    try {
      return this.#executorForCall(call).cancellationSafeToDrop(call);
    } catch (error) {
      if (error instanceof RunError)
        return false;
      throw error;
    }
  }
  override requiresResultReceipt(call: ToolCall): boolean {
    try {
      return this.#executorForCall(call).requiresResultReceipt(call);
    } catch (error) {
      if (error instanceof RunError)
        return true;
      throw error;
    }
  }
  override childCreationIntent(call: ToolCall): CreateBoundConversation | null {
    try {
      return this.#executorForCall(call).childCreationIntent(call);
    } catch (error) {
      if (error instanceof RunError)
        return null;
      throw error;
    }
  }
  override async cancelPending(call: ToolCall): Promise<void> {
    await this.#executorForCall(call).cancelPending(call);
  }
  override async releaseForFinalization(): Promise<boolean> {
    let released = false;
    for (const owner of this.#owners) {
      const result = await owner.releaseForFinalization();
      released = released || result;
    }
    return released;
  }
  override async finalizationCall(): Promise<ToolCall | null> {
    for (const owner of this.#owners) {
      const call = await owner.finalizationCall();
      if (call !== null) {
        if (this.#executorForCall(call) !== owner)
          throw new RunError('ToolRejected');
        await this.validate(call);
        return call;
      }
    }
    return null;
  }
  override validate(call: ToolCall): void | Promise<void> {
    return this.#executorForCall(call).validate(call);
  }
  override async authorizeAndExecute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutput> {
    return this.#executorForCall(call).authorizeAndExecute(call, signal);
  }
  override async resultCommitted(call: ToolCall): Promise<void> {
    await this.#executorForCall(call).resultCommitted(call);
  }
}
