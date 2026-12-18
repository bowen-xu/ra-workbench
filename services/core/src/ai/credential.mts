// Original core/ai/credential.rs, Workbench c54f796. This module never reads credentials during import.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { lstat, readFile, mkdir, chmod, open, rename, unlink } from 'node:fs/promises';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { AsyncMutex } from '../storage/synchronization.mts';
import { AiError } from './error.mts';
import type { CredentialSummary, CredentialDocument, ProviderCredential, LegacyCredentialDocument } from './credential.wire.mts';

export type { CredentialSummary } from './credential.wire.mts';
export { CredentialSummarySerde } from './credential.wire.mts';
const CREDENTIAL_SCHEMA_VERSION = 1;
const DEVELOPMENT_CREDENTIAL_PATH_VARIABLE = 'RESEARCH_ASSISTANT_CREDENTIALS_PATH';
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const credentialShape = {
  kind: 'struct',
  denyUnknown: false,
  fields: {
    apiKey: { shape: { kind: 'string' } },
    extensions: { shape: { kind: 'map', item: { kind: 'json' } }, flatten: true },
  },
} as const;
const DocumentSerde = defineSerde<CredentialDocument>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u32' } },
    providers: { shape: { kind: 'map', item: credentialShape } },
    mcp: { shape: { kind: 'map', item: credentialShape }, default: {} },
    extensions: { shape: { kind: 'map', item: { kind: 'json' } }, flatten: true },
  },
});
const legacyCredentialShape = {
  kind: 'struct',
  denyUnknown: false,
  fields: { 'api-key': {
      shape: { kind: 'option', item: { kind: 'string' } },
      aliases: ['api_key', 'apiKey'],
    } },
} as const;
const LegacySerde = defineSerde<LegacyCredentialDocument>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    DeepSeek: { shape: { kind: 'option', item: legacyCredentialShape } },
    QWen: { shape: { kind: 'option', item: legacyCredentialShape } },
  },
});

export class ProviderSecret {
  #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  expose(): string {
    return this.#value;
  }
  toJSON(): never {
    throw new Error('provider secret is not serializable');
  }
  [inspect.custom](): string {
    return 'ProviderSecret([redacted])';
  }
}

export interface CredentialApplication {
  readonly usesDevelopmentData: boolean;
  appConfigurationDirectory(): string | Promise<string>;
}

function empty(): CredentialDocument {
  return {
    schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    providers: {},
    mcp: {},
    extensions: {},
  };
}

function validMcpHandle(handle: string): boolean {
  return handle.startsWith('mcp:') && Buffer.byteLength(handle) > 4 && Buffer.byteLength(handle) <= 256 && !/\p{Cc}/u.test(handle);
}

const ALLOWED_CREDENTIAL_PROVIDERS = ['deepseek', 'qwen', 'qwen-embedding', 'openai', 'gemini'] as const;

function validateProviderId(id: string): void {
  if (!(ALLOWED_CREDENTIAL_PROVIDERS as readonly string[]).includes(id)) {
    throw new AiError('InvalidInput', '不支持的凭据 provider');
  }
}

function validate(document: CredentialDocument): void {
  if (document.schemaVersion !== CREDENTIAL_SCHEMA_VERSION || Object.keys(document.providers).some(id => !(ALLOWED_CREDENTIAL_PROVIDERS as readonly string[]).includes(id))
    || Object.values(document.providers).some(value => trim(value.apiKey) === '') || Object.keys(document.mcp).some(handle => !validMcpHandle(handle))
    || Object.values(document.mcp).some(value => trim(value.apiKey) === '')) {
    throw new AiError('CredentialInvalid');
  }
}

function credentialFor(document: CredentialDocument, id: string): ProviderCredential | undefined {
  return document.providers[id] ?? (id === 'qwen' ? document.providers['qwen-embedding'] : id === 'qwen-embedding' ? document.providers.qwen : undefined);
}

function maskSecret(value: string): string {
  return `••••${[...value].slice(-4).join('')}`;
}

function importLegacyDevelopmentDocument(bytes: Uint8Array): CredentialDocument {
  let legacy: LegacyCredentialDocument;
  try {
    legacy = LegacySerde.decode(bytes);
  } catch {
    throw new AiError('CredentialInvalid');
  }
  if (legacy.DeepSeek === null && legacy.QWen === null) {
    throw new AiError('CredentialInvalid');
  }
  const providers: Record<string, ProviderCredential> = {};
  for (const [id, credential] of [['deepseek', legacy.DeepSeek], ['qwen', legacy.QWen]] as const) {
    if (credential !== null && credential['api-key'] !== null) {
      const apiKey = trim(credential['api-key']);
      if (apiKey === '')
        throw new AiError('CredentialInvalid');
      providers[id] = { apiKey, extensions: {} };
    }
  }
  const document = { ...empty(), providers };
  validate(document);
  return document;
}
/** Whitespace-only layout of the already encoded JSON; numeric/string token bytes remain intact. */
function pretty(bytes: Uint8Array): Uint8Array {
  const raw = new TextDecoder().decode(bytes);
  let output = '';
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === undefined)
      break;
    if (quoted) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"')
        quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      output += char;
    } else if (char === '{' || char === '[') {
      depth++;
      output += char;
      if (raw[i + 1] !== (char === '{' ? '}' : ']')) {
        output += '\n' + '  '.repeat(depth);
      }
    } else if (char === '}' || char === ']') {
      depth--;
      if (raw[i - 1] !== (char === '}' ? '{' : '[')) {
        output += '\n' + '  '.repeat(depth);
      }
      output += char;
    } else if (char === ',') {
      output += ',\n' + '  '.repeat(depth);
    } else if (char === ':') {
      output += ': ';
    } else {
      output += char;
    }
  }
  return new TextEncoder().encode(output + '\n');
}

export class JsonCredentialStore {
  private constructor(private readonly filename: string, private readonly allowLegacyDevelopmentRead: boolean, private readonly operationLock = new AsyncMutex(undefined)) { }
  /** Original derived Clone copies the path/read policy and shares Arc<Mutex<()>>. */
  clone(): JsonCredentialStore {
    return new JsonCredentialStore(this.filename, this.allowLegacyDevelopmentRead, this.operationLock);
  }
  static async fromApp(app: CredentialApplication): Promise<JsonCredentialStore> {
    const explicit = process.env[DEVELOPMENT_CREDENTIAL_PATH_VARIABLE];
    if (app.usesDevelopmentData && explicit !== undefined) {
      return JsonCredentialStore.fromExplicitDevelopmentPath(explicit);
    }
    let root: string;
    try {
      root = await app.appConfigurationDirectory();
    } catch (cause) {
      throw new AiError('CredentialLocation', cause instanceof Error ? cause : new Error(String(cause)));
    }
    return JsonCredentialStore.fromPath(path.join(root, 'ai-credentials.json'));
  }
  static fromPath(filename: string): JsonCredentialStore {
    return new JsonCredentialStore(filename, false);
  }
  static fromExplicitDevelopmentPath(filename: string): JsonCredentialStore {
    return new JsonCredentialStore(filename, true);
  }
  summary(providerId: string): Promise<CredentialSummary> {
    validateProviderId(providerId);
    return this.operationLock.run(async () => {
      const credential = credentialFor(await this.readDocument(true), providerId);
      const maskedValue = credential === undefined ? null : maskSecret(credential.apiKey);
      return {
        providerId,
        configured: maskedValue !== null,
        maskedValue,
      };
    });
  }
  resolve(providerId: string): Promise<ProviderSecret> {
    validateProviderId(providerId);
    return this.operationLock.run(async () => {
      const credential = credentialFor(await this.readDocument(true), providerId);
      if (credential === undefined)
        throw new AiError('CredentialMissing');
      return new ProviderSecret(credential.apiKey);
    });
  }
  resolveMcp(handle: string): Promise<ProviderSecret> {
    if (!validMcpHandle(handle))
      throw new AiError('InvalidInput', 'MCP 凭据句柄无效');
    return this.operationLock.run(async () => {
      const credential = (await this.readDocument(true)).mcp[handle];
      if (credential === undefined)
        throw new AiError('CredentialMissing');
      return new ProviderSecret(credential.apiKey);
    });
  }
  setMcp(handle: string, secret: string | null): Promise<void> {
    if (!validMcpHandle(handle) || secret !== null && (Buffer.byteLength(trim(secret)) < 8 || Buffer.byteLength(secret) > 4096)) {
      throw new AiError('InvalidInput', 'MCP 凭据无效');
    }
    return this.operationLock.run(async () => {
      const document = await this.readDocument(false), mcp = { ...document.mcp };
      if (secret === null) {
        delete mcp[handle];
      } else {
        mcp[handle] = { apiKey: secret, extensions: {} };
      }
      await this.writeDocument({ ...document, mcp });
    });
  }
  setMcpForTest(handle: string, secret: string): Promise<void> {
    return this.setMcp(handle, secret);
  }
  set(providerId: string, secret: string): Promise<CredentialSummary> {
    validateProviderId(providerId);
    const apiKey = trim(secret);
    if (Buffer.byteLength(apiKey) < 8 || Buffer.byteLength(apiKey) > 4096) {
      throw new AiError('InvalidInput', 'API key 长度无效；现有凭据未被修改');
    }
    if (!/^[\x21-\x7E]+$/u.test(apiKey)) {
      throw new AiError('InvalidInput', 'API key 包含空白、换行或非 ASCII 字符；现有凭据未被修改');
    }
    return this.operationLock.run(async () => {
      const document = await this.readDocument(false);
      const providers = { ...document.providers };
      const old = providers[providerId];
      providers[providerId] = { apiKey, extensions: old?.extensions ?? {} };
      if (providerId === 'qwen')
        delete providers['qwen-embedding'];
      await this.writeDocument({ ...document, providers });
      return {
        providerId,
        configured: true,
        maskedValue: maskSecret(apiKey),
      };
    });
  }
  delete(providerId: string): Promise<CredentialSummary> {
    validateProviderId(providerId);
    return this.operationLock.run(async () => {
      const document = await this.readDocument(false), providers = { ...document.providers };
      delete providers[providerId];
      if (providerId === 'qwen')
        delete providers['qwen-embedding'];
      await this.writeDocument({ ...document, providers });
      return {
        providerId,
        configured: false,
        maskedValue: null,
      };
    });
  }
  private async readDocument(allowLegacy: boolean): Promise<CredentialDocument> {
    try {
      const metadata = await lstat(this.filename);
      if (metadata.isSymbolicLink() || !metadata.isFile()) {
        throw new AiError('CredentialFileType');
      }
      if (process.platform !== 'win32' && (metadata.mode & 0o077) !== 0) {
        throw new AiError('CredentialPermissions');
      }
    } catch (cause) {
      if (cause instanceof AiError)
        throw cause;
      if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
        return empty();
      }
      throw new AiError('CredentialIo', cause instanceof Error ? cause : new Error(String(cause)));
    }
    let bytes: Uint8Array;
    try {
      bytes = await readFile(this.filename);
    } catch (cause) {
      throw new AiError('CredentialIo', cause instanceof Error ? cause : new Error(String(cause)));
    }
    if (bytes.byteLength > 1024 * 1024)
      throw new AiError('CredentialInvalid');
    let document: CredentialDocument;
    try {
      document = DocumentSerde.decode(bytes);
    } catch {
      if (allowLegacy && this.allowLegacyDevelopmentRead) {
        return importLegacyDevelopmentDocument(bytes);
      }
      throw new AiError('CredentialInvalid');
    }
    validate(document);
    return document;
  }
  private async writeDocument(document: CredentialDocument): Promise<void> {
    validate(document);
    const parent = path.dirname(this.filename), fileName = path.basename(this.filename);
    if (parent === '.' && !this.filename.includes(path.sep)) {
      throw new AiError('InvalidInput', '凭据文件必须位于一个明确目录中');
    }
    if (fileName === '' || fileName === '.' || fileName === path.sep) {
      throw new AiError('InvalidInput', '凭据文件名无效');
    }
    const temporary = path.join(parent, `.${fileName}.${randomUUID()}.tmp`);
    try {
      await mkdir(parent, { recursive: true });
      if (process.platform !== 'win32')
        await chmod(parent, 0o700);
      let bytes: Uint8Array;
      try {
        bytes = pretty(DocumentSerde.encode(document));
      } catch {
        throw new AiError('CredentialInvalid');
      }
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, this.filename);
      const directory = await open(parent, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (cause) {
      try {
        await unlink(temporary);
      } catch { /* Original temporary cleanup is best-effort. */ }
      if (cause instanceof AiError)
        throw cause;
      throw new AiError('CredentialIo', cause instanceof Error ? cause : new Error(String(cause)));
    }
  }
}
