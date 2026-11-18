import {isJsonObject} from './json/value.mts';
/** Original docling-core/json.rs Parts/value and streamed Serde export.
 * MIT © 2026 Artem Kustikov; fixed vendor c54f796 with project provenance patch. */
import{encodeJsonValue,type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import type{DoclingDocument}from'./document.mts';
import{MetadataOutput}from'./metadata.mts';
import{ItemTree}from'./tree.mts';
import{Builder}from'./json/builder.mts';
import{SCHEMA_VERSION,fnv1a,refValue,round2,imageRefJson,clampProv,clampItem,integer,type ObjectValue,type PageSizes}from'./json/common.mts';
export{codeLanguageLabel,unescapeText}from'./json/common.mts';
export{tableData,tableDataWith}from'./json/table.mts';
export type JsonWriter=((chunk:Uint8Array)=>void)|{write(chunk:Uint8Array):unknown};
class OrderedObject{constructor(readonly entries:Iterable<readonly[string,StreamValue]>){}}
class OrderedArray{constructor(readonly entries:Iterable<StreamValue>){}}
type StreamValue=JsonValue|OrderedObject|OrderedArray;
function bodyValue(body:JsonValue[]):ObjectValue{return{self_ref:'#/body',children:body,content_layer:'body',name:'_root_',label:'unspecified'};}
class Parts{
 constructor(readonly name:string,readonly metadata:JsonValue|null,readonly origin:JsonValue,readonly furniture:JsonValue,readonly body:JsonValue[],readonly builder:Builder,readonly pages:Map<string,JsonValue>){}
 *entries(streamed:boolean):Generator<readonly[string,StreamValue]>{const b=this.builder;yield['schema_name','DoclingDocument'];yield['version',SCHEMA_VERSION];yield['name',this.name];yield['origin',this.origin];if(this.metadata!==null)yield['metadata',this.metadata];yield['furniture',this.furniture];yield['body',bodyValue(this.body)];yield['groups',b.groups];yield['texts',streamed?new OrderedArray((function*(){for(const[index,item]of b.texts.entries())yield item.intoValue(index);})()):b.texts.map((item,index)=>item.intoValue(index))];yield['pictures',b.pictures];yield['tables',b.tables];yield['key_value_items',b.keyValueItems];yield['form_items',[]];if(b.fieldRegions.length){yield['field_regions',b.fieldRegions];yield['field_items',b.fieldItems];}yield['pages',streamed?new OrderedObject(this.pages):Object.fromEntries(this.pages)];}
 intoValue():JsonValue{const out:ObjectValue={};for(const[key,value]of this.entries(false)){if(value instanceof OrderedArray||value instanceof OrderedObject)throw new Error('materialized export contains stream');out[key]=value;}return out;}
}
function buildParts(doc:DoclingDocument,noteKeys:boolean):Parts{const b=new Builder(noteKeys);let body:JsonValue[];if(doc.tree!==null){for(const node of doc.nodes)if(node.kind==='pageInfo'&&node.pageNo>0)b.pages.push([node.pageNo,node.width,node.height]);const tree=new ItemTree();tree.body=[...doc.tree.body];tree.items=doc.tree.items.map(item=>({...item,children:[...item.children],comments:[...item.comments]}));tree.wrapMisplacedListItems();body=b.writeTree(tree);}else body=b.walkInto(doc.nodes,'#/body');b.linkComments();const sizes:PageSizes=new Map();for(const[n,w,h]of b.pages)if(!sizes.has(n))sizes.set(n,[w,h]);if(b.pages.length){for(const[index,item]of b.texts.entries()){if(item.text!==null)clampProv(item.text.prov,sizes);else clampItem(item.valueMut(index),sizes);}for(const item of[...b.pictures,...b.tables,...b.keyValueItems])clampItem(item,sizes);}const pages=new Map<string,JsonValue>();for(const[n,w,h]of b.pages){const page:ObjectValue={size:{width:round2(w),height:round2(h)}};const image=doc.pageImages.get(n);if(image!==undefined)page.image=imageRefJson(image);page.page_no=integer(n);pages.set(String(n),page);}const metadata=MetadataOutput.inJson(doc.metadataOutput)?doc.metadata.toJson():null;return new Parts(doc.name,isJsonObject(metadata)&&Object.keys(metadata).length?metadata:null,{mimetype:'text/plain',binary_hash:fnv1a(doc.name),filename:doc.name},{self_ref:'#/furniture',children:[],content_layer:'furniture',name:'_root_',label:'unspecified'},body,b,pages);}
export function toJson(doc:DoclingDocument):JsonValue{return buildParts(doc,false).intoValue();}
export function toJsonWithNotes(doc:DoclingDocument):JsonValue{return buildParts(doc,true).intoValue();}
/** Domain Serde streaming: SDK owns all scalar JSON escaping/number encoding.
 * Only original Parts/Body/Texts container framing and two-space indentation
 * live here; no parser or parallel numeric/string codec is introduced. */
export function writeJson(doc:DoclingDocument,writer:JsonWriter,pretty:boolean):void{
 const emit=(chunk:Uint8Array):void=>{if(typeof writer==='function')writer(chunk);else writer.write(chunk);};
 const bytes=(text:string):void=>emit(new TextEncoder().encode(text));
 const scalar=(value:JsonValue):void=>emit(encodeJsonValue(typeof value==='number'&&!Number.isFinite(value)?null:value));
 function sequence(entries:Iterable<StreamValue>,depth:number):void{bytes('[');let count=0;for(const value of entries){if(count++)bytes(',');if(pretty)bytes('\n'+'  '.repeat(depth+1));write(value,depth+1);}if(count&&pretty)bytes('\n'+'  '.repeat(depth));bytes(']');}
 function mapping(entries:Iterable<readonly[string,StreamValue]>,depth:number):void{bytes('{');let count=0;for(const[key,value]of entries){if(count++)bytes(',');if(pretty)bytes('\n'+'  '.repeat(depth+1));scalar(key);bytes(pretty?': ':':');write(value,depth+1);}if(count&&pretty)bytes('\n'+'  '.repeat(depth));bytes('}');}
 function write(value:StreamValue,depth:number):void{if(value instanceof OrderedArray)sequence(value.entries,depth);else if(value instanceof OrderedObject)mapping(value.entries,depth);else if(Array.isArray(value))sequence(value,depth);else if(isJsonObject(value))mapping(Object.entries(value),depth);else scalar(value);}
 const parts=buildParts(doc,false);mapping(parts.entries(true),0);
}
