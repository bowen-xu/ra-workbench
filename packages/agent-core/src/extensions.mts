// Port of agent-core/src/extensions.rs at Workbench c54f796.
// Original Codex extension-api/MCP registry adaptation; transport and credentials remain host-owned.
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { hasControl, rustTrim, utf8Length } from './primitives.mts';

const MAX_SERVERS = 64;
const MAX_TOOLS = 512;

export interface ExtensionTool {
  readonly name: string;
  readonly description: string;
  readonly input_schema: JsonValue;
}

export interface ExtensionDescriptor {
  readonly environment_id: string;
  readonly server_id: string;
  readonly revision: string;
  readonly tools: readonly ExtensionTool[];
}

export interface RegisteredExtension {
  readonly descriptor: ExtensionDescriptor;
  readonly qualified_tools: readonly string[];
}
const MESSAGES = {
  Invalid: 'invalid extension metadata',
  Duplicate: 'extension or tool name is already registered',
  Budget: 'extension registry budget exceeded',
  Unauthorized: 'extension tool is not authorized',
  Stale: 'extension revision changed',
} as const;

export class ExtensionError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: ExtensionError['code']) {
    super(MESSAGES[code]);
    this.name = 'ExtensionError';
    this.code = code;
  }
}

export class ExtensionRegistry {
  readonly #extensions = new Map<string, RegisteredExtension>();
  readonly #tools = new Set<string>();
  clone(): ExtensionRegistry {
    const result = new ExtensionRegistry();
    for (const [key, value] of this.#extensions) {
      result.#extensions.set(key, structuredClone(value));
    }
    for (const name of this.#tools)
      result.#tools.add(name);
    return result;
  }
  register(input: ExtensionDescriptor): void {
    validateDescriptor(input);
    if (this.#extensions.has(input.server_id)) {
      throw new ExtensionError('Duplicate');
    }
    if (this.#extensions.size >= MAX_SERVERS || this.#tools.size + input.tools.length > MAX_TOOLS) {
      throw new ExtensionError('Budget');
    }
    const qualified_tools = input.tools.map(tool => `${input.server_id}__${tool.name}`);
    if (qualified_tools.some(name => this.#tools.has(name))) {
      throw new ExtensionError('Duplicate');
    }
    // Rust moves the owned descriptor into the registry; callers retain no mutable alias.
    const descriptor = structuredClone(input);
    for (const name of qualified_tools)
      this.#tools.add(name);
    this.#extensions.set(descriptor.server_id, { descriptor, qualified_tools });
  }
  get(serverId: string): RegisteredExtension | undefined {
    const extension = this.#extensions.get(serverId);
    return extension === undefined ? undefined : structuredClone(extension);
  }
  authorize(serverId: string, revision: string, qualifiedTool: string, approvedServers: ReadonlySet<string>): void {
    const extension = this.#extensions.get(serverId);
    if (extension === undefined)
      throw new ExtensionError('Unauthorized');
    if (extension.descriptor.revision !== revision) {
      throw new ExtensionError('Stale');
    }
    if (!approvedServers.has(serverId) || !extension.qualified_tools.includes(qualifiedTool)) {
      throw new ExtensionError('Unauthorized');
    }
  }
}

export function validateDescriptor(descriptor: ExtensionDescriptor): void {
  for (const value of [descriptor.environment_id, descriptor.server_id, descriptor.revision]) {
    if (rustTrim(value) === '' || utf8Length(value) > 256n || hasControl(value)) {
      throw new ExtensionError('Invalid');
    }
  }
  if (descriptor.tools.length === 0 || descriptor.tools.length > MAX_TOOLS) {
    throw new ExtensionError('Invalid');
  }
  const names = new Set<string>();
  for (const tool of descriptor.tools) {
    if (rustTrim(tool.name) === '' || utf8Length(tool.name) > 128n || hasControl(tool.name)
      || utf8Length(tool.description) > 65536n || tool.input_schema === null
      || typeof tool.input_schema !== 'object' || Array.isArray(tool.input_schema) || names.has(tool.name)) {
      throw new ExtensionError('Invalid');
    }
    names.add(tool.name);
  }
}
