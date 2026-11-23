/** Compatibility declaration for DuckDB-Wasm's older Emscripten type name. */
declare namespace Emscripten {
  interface WebAssemblyExports extends WebAssembly.Exports {}
}
