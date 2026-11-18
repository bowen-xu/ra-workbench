// Original raster/mod.rs decoded PDF-object helpers, MIT.
import {nameText,type PdfDocument,type PdfObject,type PdfDictionary} from '../pdf/object-model.mts';
import type {Ctx} from './walker.mts';
export function resolveObject(doc:PdfDocument,object:PdfObject|null|undefined):PdfObject|null {return object?.kind==='reference'?doc.getObject(object.id)??object:object??null;}
export function asDict(doc:PdfDocument,object:PdfObject|null|undefined):PdfDictionary|null{const value=resolveObject(doc,object);return value?.kind==='dictionary'?value.value:value?.kind==='stream'?value.value.dict:null;}
export function num(object:PdfObject|null|undefined):number|null{return object?.kind==='integer'?Math.fround(Number(object.value)):object?.kind==='real'?object.value:null;}
export function nums(objects:readonly PdfObject[]):number[]|null{const output:number[]=[];for(const object of objects){const value=num(object);if(value===null)return null;output.push(value);}return output;}
export function nameIs(object:PdfObject|null|undefined,value:string):boolean{return object?.kind==='name'&&nameText(object)===value;}
export function boolOrIntTrue(doc:PdfDocument,object:PdfObject|null|undefined):boolean{const value=resolveObject(doc,object);return value?.kind==='boolean'?value.value:value?.kind==='integer'?value.value!==0n:value?.kind==='real'?value.value!==0:false;}
export function integer(doc:PdfDocument,object:PdfObject|null|undefined,fallback:bigint|null=null):bigint|null{const value=resolveObject(doc,object);return value?.kind==='integer'?value.value:fallback;}
export function findResource(ctx:Ctx,kind:string,name:string|Uint8Array):PdfObject|null{const key=typeof name==='string'?name:Buffer.from(name).toString('latin1');for(const res of[ctx.res,ctx.pageRes]){const value=res===null?undefined:asDict(ctx.doc,res.get(kind))?.get(key);if(value!==undefined)return value;}return null;}
