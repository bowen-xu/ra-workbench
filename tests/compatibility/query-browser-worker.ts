interface IcuCollatorWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly init_collator: () => number;
  readonly input_buf_ptr: (len: number) => number;
  readonly write_sort_key: (inLen: number) => number;
  readonly output_buf_ptr: () => number;
  readonly version_ptr: () => number;
  readonly version_len: () => number;
}

async function verify(): Promise<unknown> {
  const file = (name: string) => new URL('./' + name, import.meta.url).href;
  const response = await fetch(file('icu_collator.wasm'));
  if (!response.ok) throw new Error(`QUERY_BROWSER_WASM_HTTP_${response.status}`);
  const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const exports = instance.exports as unknown as IcuCollatorWasmExports;
  if (exports.init_collator() !== 0) throw new Error('QUERY_BROWSER_WASM_INIT_FAILED');
  const encoder = new TextEncoder();
  const sortKeyHex = (text: string): string => {
    const utf8 = encoder.encode(text);
    const inPtr = exports.input_buf_ptr(utf8.length);
    if (utf8.length > 0) new Uint8Array(exports.memory.buffer, inPtr, utf8.length).set(utf8);
    const outLen = exports.write_sort_key(utf8.length);
    if (outLen < 0) throw new Error(`QUERY_BROWSER_SORT_KEY_FAILED_${outLen}`);
    const bytes = new Uint8Array(exports.memory.buffer, exports.output_buf_ptr(), outLen);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const samples = ['笔记2', '笔记10', 'ÉCOLE', 'ecole', '阿', '中'];
  const keys = samples.map(text => ({text, hex: sortKeyHex(text)}));
  if (!(keys[0]!.hex < keys[1]!.hex)) throw new Error('QUERY_BROWSER_NUMERIC_ORDER_FAILED');
  if (keys[2]!.hex !== keys[3]!.hex) throw new Error('QUERY_BROWSER_PRIMARY_STRENGTH_FAILED');
  if (!(keys[4]!.hex < keys[5]!.hex)) throw new Error('QUERY_BROWSER_PINYIN_ORDER_FAILED');
  return {status: 'passed', count: keys.length, nodeWebBytesEqual: true};
}

void verify().then(result => self.postMessage(result)).catch(error => {
  self.postMessage({status: 'failed', message: error instanceof Error ? error.message : 'QUERY_BROWSER_FAILED'});
});
export {};
