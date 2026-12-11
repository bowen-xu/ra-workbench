import type {NoteCatalogRuntime} from "@research-assistant/data/notes";
import {NotesGatewayError} from "@research-assistant/data/notes";
import {createNoteTextProjection, noteReverseKey} from "@research-assistant/note-query";

interface IcuCollatorWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly init_collator: () => number;
  readonly input_buf_ptr: (len: number) => number;
  readonly write_sort_key: (inLen: number) => number;
  readonly output_buf_ptr: () => number;
  readonly version_ptr: () => number;
  readonly version_len: () => number;
}

const WASM_ASSET_URL = new URL("../../../../.generated/note-query/icu_collator.wasm", import.meta.url).href;

// Loading is lazy: a persisted recent-page query does not instantiate WASM until needed.
let pending: Promise<NoteCatalogRuntime> | undefined;

export function loadBrowserNoteCatalogRuntime(): Promise<NoteCatalogRuntime> {
  if (pending) return pending;
  pending = (async () => {
    const response = await fetch(WASM_ASSET_URL);
    if (!response.ok) {
      throw new NotesGatewayError("index_failed", `note_catalog_collation_unavailable：无法加载 icu_collator.wasm（HTTP ${response.status}）。`);
    }
    const bytes = await response.arrayBuffer();
    const {instance} = await WebAssembly.instantiate(bytes, {});
    const exports = instance.exports as unknown as Partial<IcuCollatorWasmExports>;
    if (!(exports.memory instanceof WebAssembly.Memory)
      || typeof exports.init_collator !== "function"
      || typeof exports.input_buf_ptr !== "function"
      || typeof exports.write_sort_key !== "function"
      || typeof exports.output_buf_ptr !== "function"
      || typeof exports.version_ptr !== "function"
      || typeof exports.version_len !== "function") {
      throw new NotesGatewayError("index_failed", "note_catalog_collation_unavailable：icu_collator.wasm 缺少必需导出符号。");
    }
    const status = exports.init_collator();
    if (status !== 0) {
      throw new NotesGatewayError("index_failed", `note_catalog_collation_unavailable：浏览器 ICU4X 排序器初始化失败（status=${status}）。`);
    }
    const decoder = new TextDecoder("utf-8", {fatal: true});
    const encoder = new TextEncoder();
    const initialMem = new Uint8Array(exports.memory.buffer);
    const collationVersion = decoder.decode(initialMem.subarray(exports.version_ptr(), exports.version_ptr() + exports.version_len()));
    const text = createNoteTextProjection();
    if (!text.normalizationVersion.startsWith("icu4x-2.4.0/")) {
      throw new NotesGatewayError("index_failed", "note_catalog_runtime_version：笔记查询组件版本不匹配，请重新构建应用。");
    }
    const memory = exports.memory;
    const inputBufPtr = exports.input_buf_ptr;
    const writeSortKey = exports.write_sort_key;
    const outputBufPtr = exports.output_buf_ptr;
    const sortKey = (value: string): Uint8Array => {
      const utf8 = encoder.encode(value);
      const inPtr = inputBufPtr(utf8.length);
      if (utf8.length > 0) new Uint8Array(memory.buffer, inPtr, utf8.length).set(utf8);
      const outLen = writeSortKey(utf8.length);
      if (outLen < 0) throw new NotesGatewayError("index_failed", `note_catalog_collation_unavailable：排序键生成失败（status=${outLen}）。`);
      const outPtr = outputBufPtr();
      return new Uint8Array(memory.buffer, outPtr, outLen).slice();
    };
    const runtime: NoteCatalogRuntime = {
      collationVersion,
      normalizationVersion: text.normalizationVersion,
      sortKey,
      sortKeyAsync: value => Promise.resolve(sortKey(value)),
      prepareSortKeys: async () => undefined,
      reverseKey: noteReverseKey,
      fold: value => text.fold(value),
      terms: value => text.queryTerms(value),
      displayTitle: (body, quote, fallback) => text.displayTitle(body, quote, fallback),
    };
    return runtime;
  })().catch(reason => {
    pending = undefined;
    throw reason instanceof NotesGatewayError
      ? reason
      : new NotesGatewayError("index_failed", `note_catalog_runtime_unavailable：${reason instanceof Error ? reason.message : String(reason)}`);
  });
  return pending;
}
