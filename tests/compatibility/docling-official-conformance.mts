import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {ModelContext} from '../../services/docling/src/engine/model-context.mts';
import {Pipeline} from '../../services/docling/src/engine/pipeline.mts';
import {modelIdentity,readManifest} from '../../services/docling/src/model-resources.mts';

type RecordValue=Record<string,any>;
const project=resolve(import.meta.dirname,'../..'),fixtures=resolve(project,'tests/fixtures/docling/upstream');
const manifest=resolve(project,'tests/fixtures/docling/legacy-model-manifest.json');
const model=process.env.DOCLING_PRODUCTION_PARITY_MODEL_DIRECTORY??resolve(homedir(),'.research-assistant/services/docling-rs-v2/models',modelIdentity(await readManifest(manifest)).split(':').at(-1)!);
const pinned={
 'ocr_test.pdf':{sha256:'73f23122e9edbdb0a115b448e03c8064a0ea8bdc21d02917ce220cf032454f31',pages:1,texts:1,tables:0},
 'multi_page.pdf':{sha256:'956846c28f9ed9d3b5cbe071865c082bd415f56e3e299c479aeea1f615eefa61',pages:5,texts:53,tables:0},
 'scanned_chart_table.pdf':{sha256:'14dcbb04ab0fa6d67f2ddb23251d7bb99ab15b7aa6753edac211c71a044c9397',pages:1,texts:21,tables:1},
} as const;
function hash(bytes:Uint8Array):string{return createHash('sha256').update(bytes).digest('hex');}
function page(value:RecordValue):number{return typeof value.page_no==='number'?value.page_no:Number(value.page_no);}
function checkBox(value:RecordValue,width:number,height:number):void{for(const key of ['l','t','r','b']){const coordinate=value[key];assert.equal(typeof coordinate,'number');assert.ok(Number.isFinite(coordinate));assert.ok(coordinate>=0&&coordinate<=Math.max(width,height));}}
function checkProvenance(document:RecordValue):void{
 const pages=document.pages as RecordValue; const sizes=new Map(Object.values(pages).map((value:any)=>[Number(value.page_no),[value.size.width,value.size.height] as const]));
 const check=(value:RecordValue):void=>{for(const provenance of Array.isArray(value.prov)?value.prov:[]){const p=provenance as RecordValue,number_=page(p),size=sizes.get(number_);assert.ok(size,`unknown provenance page ${number_}`);checkBox(p.bbox,size[0],size[1]);const span=p.charspan;assert.ok(Array.isArray(span)&&span.length===2&&span.every((v:any)=>Number.isSafeInteger(Number(v))&&Number(v)>=0));}};
 for(const value of document.texts as RecordValue[])check(value);
 for(const value of document.tables as RecordValue[]){check(value);const data=value.data as RecordValue;for(const cell of (data.table_cells??[]) as RecordValue[])if(cell.bbox!==undefined){const number_=page(value.prov[0]);const size=sizes.get(number_);assert.ok(size);checkBox(cell.bbox,size[0],size[1]);}}
}
assert.equal(process.env.DOCLING_RS_RENDERER,'pdfium','official conformance requires PDFium');
assert.equal(process.env.DOCLING_RS_FP32,'1','official conformance requires FP32 models');
const context=await ModelContext.open(model),pipeline=await Pipeline.new(context);pipeline.ocrScale(3);
const reports:RecordValue[]=[];
try{for(const [name,expectation] of Object.entries(pinned)){
 const bytes=await readFile(resolve(fixtures,name));assert.equal(hash(bytes),expectation.sha256,`${name} fixture drifted`);
 const document=await pipeline.convert(bytes,null,name),value=document.exportToJsonValue() as RecordValue;
 assert.equal(Object.keys(value.pages).length,expectation.pages,`${name} page count`);assert.equal(value.texts.length,expectation.texts,`${name} text count`);assert.equal(value.tables.length,expectation.tables,`${name} table count`);checkProvenance(value);
 const texts=(value.texts as RecordValue[]).map(item=>String(item.text)).join(' ');
 if(name==='ocr_test.pdf')assert.ok(texts.includes('self contained package'));
 if(name==='multi_page.pdf'){for(const expected of ['The Evolution of the Word Processor','Pre-Digital Era','Artificial Intelligence'])assert.ok(texts.includes(expected),`${name} missing ${expected}`);}
 if(name==='scanned_chart_table.pdf'){const cells=(value.tables[0] as RecordValue).data.table_cells as RecordValue[];for(const expected of ['Aquifer system','Ogallala','Guarani','420','380'])assert.ok(cells.some(cell=>cell.text===expected),`${name} missing cell ${expected}`);const markdown=document.exportToMarkdown();assert.match(markdown,/\|\s*Aquifer system\s*\|/u);assert.match(markdown,/\|\s*Ogallala\s*\|\s*420\s*\|/u);assert.doesNotMatch(markdown,/<!-- table -->/u);}
 reports.push({fixture:name,sha256:expectation.sha256,pages:expectation.pages,texts:expectation.texts,tables:expectation.tables,markdownTable:name==='scanned_chart_table.pdf',sourceCoordinateChecks:'passed'});
 }}finally{await pipeline.close();}
console.log(JSON.stringify({passed:true,model,renderer:process.env.DOCLING_RS_RENDERER,precision:'fp32',fixtures:reports},null,2));
