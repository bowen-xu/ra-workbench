/** Original tf_core.rs optional ML matcher diagnostic JSONL append (MIT). */
import{appendFileSync}from'node:fs';import{join}from'node:path';
import{encodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import type{TfCell,PdfWord}from'../tf-match.mts';
export function dumpMatchInputs(directory:string,cells:readonly TfCell[],words:readonly PdfWord[]):void{const value={table_cells:cells.map(c=>({bbox:c.bbox,cell_id:BigInt(c.cellId),row_id:BigInt(c.rowId),column_id:BigInt(c.columnId),cell_class:c.cellClass,colspan_val:BigInt(c.colspanVal),rowspan_val:BigInt(c.rowspanVal)})),pdf_cells:words.map(w=>({id:BigInt(w.id),bbox:w.bbox,text:w.text}))};try{const encoded=encodeJsonValue(value);appendFileSync(join(directory,'tf_match_dump.jsonl'),Buffer.concat([encoded,Buffer.from('\n')]));}catch{/* Original optional dump discards file-write errors. */}}
