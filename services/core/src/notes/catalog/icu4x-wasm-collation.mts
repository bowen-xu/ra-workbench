/**
 * Self-contained ICU4X WASM collation sort-key producer (`icu_collator::write_sort_key_to`).
 *
 * Loads the fixed checked-in `icu_collator.wasm` (~1.15 MiB) built from
 * `services/core/native/icu-collator-wasm/` (~1.7 ms cold init, ~5.5 µs per key,
 * byte-for-byte identical across macOS / Windows / Linux / Browser, zero OS ICU
 * dependency, zero DuckDB / `~/.duckdb` cache).
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {NoteCollation} from '@research-assistant/note-query';

interface IcuCollatorWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly init_collator: () => number;
  readonly input_buf_ptr: (len: number) => number;
  readonly write_sort_key: (inLen: number) => number;
  readonly output_buf_ptr: () => number;
  readonly version_ptr: () => number;
  readonly version_len: () => number;
}

const DEFAULT_WASM_URL = new URL('./icu_collator.wasm', import.meta.url);
const moduleCache = new Map<string, WebAssembly.Module>();

function validateExports(raw: WebAssembly.Exports): IcuCollatorWasmExports {
  if (!(raw.memory instanceof WebAssembly.Memory)
    || typeof raw.init_collator !== 'function'
    || typeof raw.input_buf_ptr !== 'function'
    || typeof raw.write_sort_key !== 'function'
    || typeof raw.output_buf_ptr !== 'function'
    || typeof raw.version_ptr !== 'function'
    || typeof raw.version_len !== 'function') {
    throw new Error('note_catalog_collation_unavailable：icu_collator.wasm 缺少必需导出符号。');
  }
  return raw as unknown as IcuCollatorWasmExports;
}

function loadWasmModule(wasmPath?: string): WebAssembly.Module {
  const resolvedPath = wasmPath ?? fileURLToPath(DEFAULT_WASM_URL);
  const cached = moduleCache.get(resolvedPath);
  if (cached !== undefined) return cached;
  let bytes: Buffer;
  try {
    bytes = readFileSync(resolvedPath);
  } catch (cause) {
    throw new Error(`note_catalog_collation_unavailable：无法读取 icu_collator.wasm（${resolvedPath}）。`, {cause});
  }
  let compiled: WebAssembly.Module;
  try {
    compiled = new WebAssembly.Module(new Uint8Array(bytes));
  } catch (cause) {
    throw new Error(`note_catalog_collation_unavailable：icu_collator.wasm 无法编译（${resolvedPath}）。`, {cause});
  }
  moduleCache.set(resolvedPath, compiled);
  return compiled;
}

export interface Icu4xWasmCollationOptions {
  /** Optional explicit `.wasm` file path (overrides bundled asset; used in tests). */
  readonly wasmPath?: string;
}

/**
 * Opens a self-contained ICU4X WASM collator configured for
 * `zh-CN-u-kn-true` with Primary strength. Call `close()` after all SQLite
 * callbacks borrowing it have stopped.
 */
export function openIcu4xWasmCollation(options: Icu4xWasmCollationOptions = {}): NoteCollation {
  const module = loadWasmModule(options.wasmPath);
  let exports: IcuCollatorWasmExports;
  try {
    const instance = new WebAssembly.Instance(module, {});
    exports = validateExports(instance.exports);
  } catch (cause) {
    throw new Error('note_catalog_collation_unavailable：无法实例化 icu_collator.wasm。', {cause});
  }
  const initStatus = exports.init_collator();
  if (initStatus !== 0) {
    throw new Error(`note_catalog_collation_unavailable：ICU4X 排序器初始化失败（status=${initStatus}）。`);
  }
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const encoder = new TextEncoder();
  const initialMemory = new Uint8Array(exports.memory.buffer);
  const versionStart = exports.version_ptr();
  const versionLength = exports.version_len();
  const collationVersion = decoder.decode(initialMemory.subarray(versionStart, versionStart + versionLength));
  if (!/^icu4x-\d+\.\d+\.\d+\/zh-CN\/kn-primary\/v1$/u.test(collationVersion)) {
    throw new Error(`note_catalog_collation_unavailable：ICU4X 排序器版本格式无效（${collationVersion}）。`);
  }
  let closed = false;

  return {
    collationVersion,
    sortKey(text: string): Uint8Array {
      if (closed) throw new Error('note_query_runtime_closed');
      const utf8 = encoder.encode(text);
      const inPtr = exports.input_buf_ptr(utf8.length);
      if (utf8.length > 0) {
        new Uint8Array(exports.memory.buffer, inPtr, utf8.length).set(utf8);
      }
      const outLen = exports.write_sort_key(utf8.length);
      if (outLen < 0) {
        throw new Error(`note_catalog_collation_unavailable：ICU4X 排序键生成失败（status=${outLen}）。`);
      }
      const outPtr = exports.output_buf_ptr();
      return new Uint8Array(exports.memory.buffer, outPtr, outLen).slice();
    },
    close(): void {
      closed = true;
    },
  };
}
