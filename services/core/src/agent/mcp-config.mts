import { tomlJsonValue } from './config/toml-json.mts';
// Original app-owned MCP TOML: bounded no-follow reads, explicit environment and opaque credential handles.
import { parse as parseToml } from 'smol-toml';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { Directory, readBoundedFile } from './instructions/directory.mts';
import type { ProcessSpec } from './process.mts';

const MAX_DOCUMENT_BYTES = 256 * 1024, MAX_TEXT_BYTES = 4096;
const MESSAGES = {
  Invalid: 'MCP configuration is invalid',
  Budget: 'MCP configuration exceeds its budget',
  Unavailable: 'MCP configuration could not be read safely',
};

export class McpConfigError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'McpConfigError';
  }
}
export { McpConfigError as Error };
export type Transport = {
  kind: 'stdio';
  program: string;
  arguments: readonly string[];
  directory: string;
} | {
  kind: 'streamableHttp';
  url: string;
};

export class ConfiguredServer {
  constructor(readonly serverId: string, readonly environmentId: string, readonly revision: string, readonly transport: Transport, readonly environment: ReadonlyMap<string, string>, readonly credentialHandle: string | null, readonly enabled: boolean) { }
  processSpec(): ProcessSpec | null {
    return this.transport.kind === 'stdio' ? {
      program: this.transport.program,
      arguments: [...this.transport.arguments],
      directory: this.transport.directory,
      environment: new Map(this.environment),
    } : null;
  }
}

interface Server {
  environment_id: string;
  revision: string;
  transport: string | null;
  url: string | null;
  program: string | null;
  arguments: string[];
  directory: string | null;
  environment: Record<string, string>;
  credential_handle: string | null;
  enabled: boolean;
}
const text = { kind: 'string' } as const;
const optional = { kind: 'option', item: text } as const;
const ServerSerde = defineSerde<Server>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    environment_id: { shape: text },
    revision: { shape: text },
    transport: { shape: optional },
    url: { shape: optional },
    program: { shape: optional },
    arguments: { shape: { kind: 'array', item: text }, default: [] },
    directory: { shape: optional },
    environment: { shape: { kind: 'map', item: text }, default: {} },
    credential_handle: { shape: optional },
    enabled: { shape: { kind: 'bool' }, default: true },
  },
});
const DocumentSerde = defineSerde<{
  schema_version: number;
  servers: Record<string, Server>;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schema_version: { shape: { kind: 'u32' } },
    servers: { shape: { kind: 'map', item: ServerSerde.shape }, default: {} },
  },
});

export function parse(text_: string) {
  if (Buffer.byteLength(text_) > MAX_DOCUMENT_BYTES) {
    throw new McpConfigError('Budget');
  }
  let document;
  try {
    document = DocumentSerde.decode(encodeJsonValue(tomlJsonValue(parseToml(text_, { integersAsBigInt: true }))));
  } catch {
    throw new McpConfigError('Invalid');
  }
  if (document.schema_version !== 1)
    throw new McpConfigError('Invalid');
  if (Object.keys(document.servers).length > 64)
    throw new McpConfigError('Budget');
  return Object.entries(document.servers).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(([id, server]) => validate(id, server));
}

export async function readFromRoot(root: string) {
  const text = await readTextFromRoot(root);
  return text === null ? null : parse(text);
}

export async function readTextFromRoot(root: string) {
  if (!isAbsolute(root))
    throw new McpConfigError('Invalid');
  let metadata;
  try {
    metadata = await lstat(root);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT')
      return null;
    throw new McpConfigError('Unavailable');
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new McpConfigError('Invalid');
  }
  let directory: Directory;
  try {
    directory = await Directory.root(await realpath(root));
  } catch {
    throw new McpConfigError('Unavailable');
  }
  try {
    let agent;
    try {
      agent = await directory.optionalChild('agent');
    } catch {
      throw new McpConfigError('Unavailable');
    }
    if (!agent)
      return null;
    try {
      let file;
      try {
        file = await agent.configFile('mcp.toml');
      } catch {
        throw new McpConfigError('Unavailable');
      }
      if (!file)
        return null;
      try {
        let bytes: Buffer;
        try {
          if ((await file.stat({ bigint: true })).size > BigInt(MAX_DOCUMENT_BYTES)) {
            throw new McpConfigError('Budget');
          }
          bytes = await readBoundedFile(file, MAX_DOCUMENT_BYTES + 1);
        } catch (cause) {
          throw cause instanceof McpConfigError ? cause : new McpConfigError('Unavailable');
        }
        if (bytes.length > MAX_DOCUMENT_BYTES)
          throw new McpConfigError('Budget');
        let text_: string;
        try {
          text_ = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          throw new McpConfigError('Invalid');
        }
        parse(text_);
        return text_;
      } finally {
        await file.close();
      }
    } finally {
      await agent.close();
    }
  } finally {
    await directory.close();
  }
}

function validate(id: string, server: Server) {
  validateText(id);
  validateText(server.environment_id);
  validateText(server.revision);
  if (server.arguments.length > 64 || Object.keys(server.environment).length > 64) {
    throw new McpConfigError('Budget');
  }
  const arguments_ = [...server.arguments];
  for (const value of arguments_)
    validateText(value);
  const environment = new Map(Object.entries(server.environment).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
  for (const [key, value] of environment) {
    validateText(key);
    validateText(value);
  }
  if (server.credential_handle !== null)
    validateText(server.credential_handle);
  let transport: Transport;
  switch (server.transport ?? 'stdio') {
    case 'stdio':
      if (server.program === null || server.directory === null || !isAbsolute(server.program) || !isAbsolute(server.directory)) {
        throw new McpConfigError('Invalid');
      }
      transport = {
        kind: 'stdio',
        program: server.program,
        arguments: arguments_,
        directory: server.directory,
      };
      break;
    case 'streamable_http': {
      if (arguments_.length || server.program !== null || server.directory !== null || environment.size || server.url === null) {
        throw new McpConfigError('Invalid');
      }
      let parsed: URL;
      try {
        parsed = new URL(server.url);
      } catch {
        throw new McpConfigError('Invalid');
      }
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash || parsed.protocol === 'http:' && !isLoopbackHost(parsed)) {
        throw new McpConfigError('Invalid');
      }
      validateText(server.url);
      transport = { kind: 'streamableHttp', url: server.url };
      break;
    }
    default: throw new McpConfigError('Invalid');
  }
  return new ConfiguredServer(id, server.environment_id, server.revision, transport, environment, server.credential_handle, server.enabled);
}

export function isLoopbackHost(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  return host.toLowerCase() === 'localhost' || isIP(host) === 4 && host.split('.')[0] === '127' || isIP(host) === 6 && host === '::1';
}

function validateText(value: string) {
  if (value === '' || Buffer.byteLength(value) > MAX_TEXT_BYTES || /\p{Cc}/u.test(value)) {
    throw new McpConfigError('Invalid');
  }
}
