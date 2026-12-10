// Handle-relative no-follow state, inode lock, revision CAS and replay receipts for system documents.
import {createHash, randomUUID} from 'node:crypto';
import {stat, realpath, mkdir} from 'node:fs/promises';
import {lockDescriptor} from '../runtime/file-lock.mts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {Directory, type NativeFile} from '../agent/instructions/directory.mts';
import * as registry from './registry.mts';
import type {Definition} from './registry.mts';

interface Entry {content: string; baseline: string}
interface State {version: number; documents: Record<string, Entry>; receipts: Record<string, string>}
export interface Document {id: string; name: string; workflow: string; path: string; content: string; baseline: string; revision: string}

const EntrySerde = defineSerde<Entry>({kind: 'struct', denyUnknown: true, fields: {content: {shape: {kind: 'string'}}, baseline: {shape: {kind: 'string'}}}});
const StateSerde = defineSerde<State>({kind: 'struct', denyUnknown: true, fields: {version: {shape: {kind: 'u8'}}, documents: {shape: {kind: 'map', item: EntrySerde.shape}}, receipts: {shape: {kind: 'map', item: {kind: 'string'}}, default: {}}}});
export const DocumentSerde = defineSerde<Document>({kind: 'struct', denyUnknown: false, fields: Object.fromEntries(['id', 'name', 'workflow', 'path', 'content', 'baseline', 'revision'].map(key => [key, {shape: {kind: 'string'}}]))});

const FILE = 'builtin-documents.v1.json', LIMIT = 2097152n, MAX_STORED_DOCUMENTS = 64;
function inaccessible(): never {throw new Error('无法访问内置文档存储');}
async function exists(filePath: string) {try {await stat(filePath); return true;} catch {return false;}}
async function directory(root: string) {try {return await Directory.root(await realpath(root));} catch {inaccessible();}}
async function readLimit(file: NativeFile, limit: bigint) {
  const chunks: Buffer[] = []; let remaining = limit;
  while (remaining > 0n) {
    const buffer = Buffer.alloc(Number(remaining > 65536n ? 65536n : remaining));
    const {bytesRead} = await file.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    chunks.push(buffer.subarray(0, bytesRead));
    remaining -= BigInt(bytesRead);
  }
  return Buffer.concat(chunks);
}

function resolveDefs(root: string, definitions?: readonly Definition[]): readonly Definition[] {
  return definitions ?? registry.definitionsForRoot(root);
}

export async function readState(root: string, definitions?: readonly Definition[]): Promise<State> {
  if (!await exists(root)) return {version: 1, documents: {}, receipts: {}};
  const defs = resolveDefs(root, definitions);
  const dir = await directory(root);
  try {
    let file; try {file = await dir.configFile(FILE);} catch {inaccessible();}
    if (file === null || file === undefined) return {version: 1, documents: {}, receipts: {}};
    try {
      let size: bigint; try {size = (await file.stat({bigint: true})).size;} catch {inaccessible();}
      if (size > LIMIT) throw new Error('内置文档存储超过容量');
      let bytes: Uint8Array, state: State;
      try {bytes = await readLimit(file, LIMIT + 1n); state = StateSerde.decode(bytes);} catch {inaccessible();}
      if (BigInt(bytes.length) > LIMIT || state.version !== 1 || Object.keys(state.documents).length > Math.max(defs.length, MAX_STORED_DOCUMENTS)) {
        throw new Error('内置文档存储格式无效');
      }
      // Validate entries owned by currently enabled plugins; preserve entries belonging to disabled plugins.
      for (const [id, entry] of Object.entries(state.documents)) {
        if (defs.some(item => item.id === id)) {
          registry.validate(id, entry.content, defs);
          registry.validate(id, entry.baseline, defs);
        }
      }
      return state;
    } finally {await file.close();}
  } finally {await dir.close();}
}

async function installed(root: string, relativePath: string) {
  if (!await exists(root)) return null;
  let dir = await directory(root);
  try {
    const parts = relativePath.split('/');
    for (const part of parts.slice(0, -1)) {
      let next; try {next = await dir.optionalChild(part);} catch {inaccessible();}
      if (!next) return null;
      await dir.close(); dir = next;
    }
    let file; try {file = await dir.configFile(parts.at(-1)!);} catch {inaccessible();}
    if (!file) return null;
    try {
      let text: string;
      try {text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(await readLimit(file, 131073n));} catch {inaccessible();}
      if (Buffer.byteLength(text) > 131072) throw new Error('内置技能超过容量');
      return text;
    } finally {await file.close();}
  } finally {await dir.close();}
}

export async function document(root: string, id: string, state: State, definitions?: readonly Definition[]): Promise<Document> {
  const defs = resolveDefs(root, definitions);
  const d = registry.definition(id, defs);
  let entry = state.documents[id];
  if (!entry) {
    const fallback = d.skillPath === null ? d.embedded : (await installed(root, d.skillPath)) ?? d.embedded;
    entry = {content: fallback, baseline: fallback};
  }
  registry.validate(id, entry.content, defs);
  const revision = createHash('sha256').update(`${entry.content}\0${entry.baseline}`).digest('hex');
  return {id, name: d.name, workflow: d.workflow, path: registry.path(id, defs), content: entry.content, baseline: entry.baseline, revision};
}

export async function read(root: string, id: string, definitions?: readonly Definition[]): Promise<Document> {
  const defs = resolveDefs(root, definitions);
  return document(root, id, await readState(root, defs), defs);
}

export async function list(root: string, definitions?: readonly Definition[]): Promise<Document[]> {
  const defs = resolveDefs(root, definitions);
  const state = await readState(root, defs), output: Document[] = [];
  for (const d of defs) output.push(await document(root, d.id, state, defs));
  return output;
}

async function save(root: string, state: State) {
  let bytes: Uint8Array; try {bytes = StateSerde.encode(state);} catch {inaccessible();}
  if (BigInt(bytes.length) > LIMIT) throw new Error('内置文档存储超过容量');
  const dir = await directory(root);
  try {
    const name = `.builtin-${randomUUID()}.tmp`;
    let file;
    try {
      file = await dir.openNew(name, 0o600);
      let offset = 0;
      while (offset < bytes.length) offset += (await file.write(bytes, offset, bytes.length - offset, null)).bytesWritten;
      await file.sync();
      await dir.rename(name, FILE);
    } catch {inaccessible();} finally {await file?.close();}
  } finally {await dir.close();}
}

export function write(root: string, id: string, expected: string, content: string, baseline: string, definitions?: readonly Definition[]) {
  return writeInner(root, id, expected, content, baseline, null, definitions);
}

export function commit(root: string, id: string, expected: string, content: string, baseline: string, request: string, definitions?: readonly Definition[]) {
  return writeInner(root, id, expected, content, baseline, request, definitions);
}

export async function receipt(root: string, request: string, definitions?: readonly Definition[]): Promise<Document | null> {
  const defs = resolveDefs(root, definitions);
  const state = await readState(root, defs), id = state.receipts[request];
  return id === undefined ? null : document(root, id, state, defs);
}

async function writeInner(root: string, id: string, expected: string, content: string, baseline: string, request: string | null, definitions?: readonly Definition[]) {
  const defs = resolveDefs(root, definitions);
  registry.validate(id, content, defs);
  registry.validate(id, baseline, defs);
  try {await mkdir(root, {recursive: true});} catch {inaccessible();}
  const dir = await directory(root);
  try {
    let lock; try {lock = await dir.openLock('.builtin-documents.lock', 0o600);} catch {inaccessible();}
    try {
      let regular: boolean; try {regular = (await lock.stat()).isFile();} catch {inaccessible();}
      if (!regular) throw new Error('内置文档锁文件无效');
      try {await lockDescriptor(lock.fd, 'exclusive');} catch {inaccessible();}
      const state = await readState(root, defs);
      if (request !== null && Object.hasOwn(state.receipts, request)) {
        if (state.receipts[request] !== id) throw new Error('写入请求身份冲突');
        return document(root, id, state, defs);
      }
      const current = await document(root, id, state, defs);
      if (current.revision !== expected) throw new Error('文档已变化，请重新读取；本地编辑已保留');
      Object.defineProperty(state.documents, id, {value: {content, baseline}, enumerable: true, writable: true, configurable: true});
      if (request !== null) {
        if (Object.keys(state.receipts).length >= 4096) throw new Error('内置文档写入回执超过容量');
        Object.defineProperty(state.receipts, request, {value: id, enumerable: true, writable: true, configurable: true});
      }
      await save(root, state);
      return document(root, id, state, defs);
    } finally {await lock.close();}
  } finally {await dir.close();}
}

export async function skillOverride(root: string, source: string, definitions?: readonly Definition[]): Promise<string | null> {
  const defs = resolveDefs(root, definitions);
  const d = defs.find(item => item.skillPath === source);
  return d ? ((await readState(root, defs)).documents[d.id]?.content ?? null) : null;
}

export async function prompt(root: string, id: string, definitions?: readonly Definition[]): Promise<string> {
  return (await read(root, id, definitions)).content;
}
