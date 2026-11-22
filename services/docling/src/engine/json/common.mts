import {isJsonObject} from './value.mts';
/** Original docling-core/json.rs helpers, MIT © 2026 Artem Kustikov. */
import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import type{Box4,PictureImage,PictureClass,PictureDescription}from'../document.mts';
import type{Formatting,TreeTrack,TreeProv}from'../tree.mts';
import{doclingDataUri}from'../pixel-digest.mts';
export type ObjectValue=Record<string,JsonValue>;
export const SCHEMA_VERSION='1.10.0';
/**
 * Docling's exported document is ordinary JSON. Rust's usize/u32/u8 fields
 * therefore remain JSON numbers; only fields that are genuinely u64 (such as
 * the FNV hash) use the SDK's bigint representation. Keeping these bounded
 * values as numbers preserves the original wire shape and downstream parser
 * expectations for page numbers and character spans.
 */
export function integer(value:number):number{if(!Number.isSafeInteger(value)||value<0)throw new RangeError('invalid Docling integer');return value;}
const CODE_LANGUAGES=['Ada','Awk','Bash','bc','C','C#','C++','CMake','COBOL','CSS','Ceylon','Clojure','Crystal','Cuda','Cython','D','Dart','dc','Dockerfile','DocLang','Elixir','Erlang','FORTRAN','Forth','Go','HTML','Haskell','Haxe','Java','JavaScript','JSON','Julia','Kotlin','Latex','Lisp','Lua','Matlab','MoonScript','Nim','OCaml','ObjectiveC','Octave','PHP','Pascal','Perl','Prolog','Python','Racket','Ruby','Rust','SML','SQL','Scala','Scheme','Swift','Tikz','TypeScript','VisualBasic','XML','YAML'];
const asciiLower=(value:string):string=>value.replace(/[A-Z]/gu,c=>c.toLowerCase());
export function codeLanguage(language:string|null):string{return language===null?'unknown':CODE_LANGUAGES.find(value=>asciiLower(value)===asciiLower(language))??'unknown';}
export const codeLanguageLabel=(language:string):string=>codeLanguage(language);
export function obj(value:JsonValue|undefined):ObjectValue{if(!isJsonObject(value))throw new TypeError('Docling JSON expected object');return value;}
export function array(value:JsonValue|undefined):JsonValue[]{if(!Array.isArray(value))throw new TypeError('Docling JSON expected array');return value;}
export const refValue=(value:string):ObjectValue=>({'$ref':value});
export function refIndex(value:string):number|null{const last=value.split('/').at(-1);if(last===undefined||!/^\d+$/u.test(last))return null;const number=Number(last);return Number.isSafeInteger(number)?number:null;}
export function groupIndex(value:string):number{const index=refIndex(value);if(index===null)throw new Error('group ref');return index;}
export function unescapeText(text:string):string{return text.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').replaceAll('\\_','_');}
/** Rust serializes this u64 as a JSON number; expose the same rounded JS
 * number at the document boundary rather than leaking an SDK bigint into a
 * value that callers pass through JSON.stringify. */
export function fnv1a(value:string):number{let hash=0xcbf29ce484222325n;for(const byte of Buffer.from(value)){hash^=BigInt(byte);hash=BigInt.asUintN(64,hash*0x100000001b3n);}return Number(hash);}
export function round2(value:number):number{return(Math.sign(value)*Math.round(Math.abs(value)*100))/100;}
export const numberValue=(value:number):number|null=>Number.isFinite(value)?value:null;
export function formattingJson(value:Formatting):JsonValue{return{bold:value.bold,italic:value.italic,underline:value.underline,strikethrough:value.strikethrough,script:value.script};}
export function trackJson(value:TreeTrack):JsonValue{const result:ObjectValue={kind:'track',start_time:numberValue(value.startTime),end_time:numberValue(value.endTime)};if(value.identifier!==null)result.identifier=value.identifier;if(value.voice!==null)result.voice=value.voice;return result;}
export function imageRefJson(image:PictureImage):ObjectValue{const[mimetype,uri]=doclingDataUri(image);return{mimetype,dpi:integer(image.dpi),size:{width:image.width,height:image.height},uri};}
export function descriptionMeta(value:PictureDescription):ObjectValue{return{description:{created_by:value.provenance,text:value.text},annotations:[{kind:'description',text:value.text,provenance:value.provenance}]};}
export function classificationMeta(classes:readonly PictureClass[]):ObjectValue{return{classification:{predictions:classes.map(value=>({confidence:numberValue(value.confidence),created_by:'DocumentPictureClassifier',class_name:value.className}))},annotations:[{kind:'classification',provenance:'DocumentPictureClassifier',predicted_classes:classes.map(value=>({class_name:value.className,confidence:numberValue(value.confidence)}))}]};}
export function pictureMeta(classes:readonly PictureClass[]|null,description:PictureDescription|null):ObjectValue|null{const meta:ObjectValue={},annotations:JsonValue[]=[];if(description!==null){const value=descriptionMeta(description);annotations.push(array(value.annotations)[0]??null);meta.description=value.description??null;}if(classes!==null){const value=classificationMeta(classes);annotations.unshift(array(value.annotations)[0]??null);meta.classification=value.classification??null;}if(Object.keys(meta).length===0)return null;meta.annotations=annotations;return meta;}
export interface ExactProv{pageNo:number;bbox:Box4;bottomLeft:boolean;charspan:[number,number]}
export type ProvSlot=ExactProv|null;
export function exactFrom(value:TreeProv):ExactProv{return{pageNo:value.pageNo,bbox:[...value.bbox],bottomLeft:value.bottomLeft,charspan:[...value.charspan]};}
export function provValue(value:ProvSlot):JsonValue{if(value===null)return[];const[l,t,r,b]=value.bbox;return[{page_no:integer(value.pageNo),bbox:{l:numberValue(l),t:numberValue(t),r:numberValue(r),b:numberValue(b),coord_origin:value.bottomLeft?'BOTTOMLEFT':'TOPLEFT'},charspan:value.charspan.map(integer)}];}
export type PageSizes=Map<number,readonly[number,number]>;
export function clampProv(value:ProvSlot,sizes:PageSizes):void{if(value===null)return;const size=sizes.get(value.pageNo);if(size===undefined)return;value.bbox=value.bbox.map((v,index)=>Number.isFinite(v)?round2(Math.min(Math.max(v,0),Math.max(size[index%2]??0,0))):v)as Box4;}
export function clampItem(item:ObjectValue,sizes:PageSizes):void{const size=(value:JsonValue|undefined):readonly[number,number]|undefined=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?sizes.get(value):typeof value==='bigint'&&value>=0n&&value<=BigInt(Number.MAX_SAFE_INTEGER)?sizes.get(Number(value)):undefined;const clamp=(value:JsonValue|undefined,dimensions:readonly[number,number]):void=>{if(!isJsonObject(value))return;const bbox=obj(value);for(const[key,hi]of[['l',dimensions[0]],['r',dimensions[0]],['t',dimensions[1]],['b',dimensions[1]]]as const){const entry=bbox[key];if(typeof entry==='number')bbox[key]=numberValue(round2(Math.min(Math.max(entry,0),Math.max(hi,0))));}};const pages=new Set<number|bigint>();if(Array.isArray(item.prov))for(const entry of item.prov){if(!isJsonObject(entry))continue;if((typeof entry.page_no==='number'&&Number.isSafeInteger(entry.page_no)&&entry.page_no>=0)||(typeof entry.page_no==='bigint'&&entry.page_no>=0n))pages.add(entry.page_no);const dimensions=size(entry.page_no);if(dimensions!==undefined)clamp(entry.bbox,dimensions);}if(pages.size!==1||!isJsonObject(item.data))return;const dimensions=size([...pages][0]);if(dimensions===undefined)return;for(const key of['table_cells','grid']){const rows=item.data[key];if(!Array.isArray(rows))continue;for(const row of rows)for(const cell of Array.isArray(row)?row:[row])if(isJsonObject(cell))clamp(cell.bbox,dimensions);}}
