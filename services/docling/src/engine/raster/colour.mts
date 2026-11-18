// Original raster/mod.rs Cs/colour-space/palette/sample algorithms, MIT.
import {nameText,type PdfDocument,type PdfObject,type PdfDictionary} from '../pdf/object-model.mts';
import {resolveObject,asDict,integer} from './objects.mts';
import {toByte,sat} from './geometry.mts';
const f=Math.fround;
export type Rgb=readonly[number,number,number];
export type Cs={kind:'gray'}|{kind:'rgb';calRgbWithTransform:boolean}|{kind:'indexed';base:'gray'|'rgb';hival:number;table:Uint8Array};
export function colorSpace(doc:PdfDocument,object:PdfObject,res:PdfDictionary|null,pageRes:PdfDictionary|null):Cs{
  const value=resolveObject(doc,object);
  if(value?.kind==='name'){
    const name=nameText(value);if(['DeviceGray','G','CalGray'].includes(name))return{kind:'gray'};
    if(['DeviceRGB','RGB','CalRGB'].includes(name))return{kind:'rgb',calRgbWithTransform:false};
    if(!['DeviceCMYK','CMYK','Pattern','I','Indexed'].includes(name))for(const resource of[res,pageRes]){const found=resource===null?undefined:asDict(doc,resource.get('ColorSpace'))?.get(name);if(found!==undefined)return colorSpace(doc,found,null,null);}
    throw new Error(`colour space /${name}`);
  }
  if(value?.kind!=='array')throw new Error('colour space');
  const array=value.value,family=resolveObject(doc,array[0]);if(family?.kind!=='name')throw new Error('colour space');
  const name=nameText(family);
  if(name==='CalGray')return{kind:'gray'};
  if(name==='CalRGB'){const dict=asDict(doc,array[1]);return{kind:'rgb',calRgbWithTransform:dict!==null&&(dict.has('Gamma')||dict.has('Matrix'))};}
  if(name==='ICCBased'){
    const profile=resolveObject(doc,array[1]);if(profile?.kind!=='stream')throw new Error('ICCBased stream');
    const n=integer(doc,profile.value.dict.get('N'),0n),bytes=doc.decompressStream(profile.value)??new Uint8Array();
    if(n===3n&&bytes.length===3144&&Buffer.from(bytes.subarray(400,417)).toString('latin1')==='sRGB IEC61966-2.1')return{kind:'rgb',calRgbWithTransform:false};
    throw new Error('ICC profile (Little-CMS transform)');
  }
  if(name==='Indexed'||name==='I'){
    if(array.length<4)throw new Error('Indexed array');const base=colorSpace(doc,array[1]!,res,pageRes);if(base.kind==='indexed')throw new Error('Indexed over Indexed');
    const high=integer(doc,array[2],0n)??0n,hival=Number(high<0n?0n:high>255n?255n:high),lookup=resolveObject(doc,array[3]);let table:Uint8Array;
    if(lookup?.kind==='string')table=lookup.value.slice();else if(lookup?.kind==='stream'){const data=doc.decompressStream(lookup.value);if(data===null)throw new Error('Indexed lookup: stream decompression failed');table=data;}else throw new Error('Indexed lookup');
    return{kind:'indexed',base:base.kind,hival,table};
  }throw new Error(`colour space /${name}`);
}
function rgbOf(cs:Cs,value:number):Rgb{
  if(cs.kind!=='indexed'){const gray=toByte(value);return[gray,gray,gray];}
  const index=sat(value),channels=cs.base==='gray'?1:3;if(index<0||index>cs.hival)return[0,0,0];const start=index*channels;if(start+channels>cs.table.length)return[0,0,0];
  const comp=(i:number):number=>toByte(f(cs.table[start+i]!/255));return cs.base==='gray'?[comp(0),comp(0),comp(0)]:[comp(0),comp(1),comp(2)];
}
export function palette(cs:Cs,bits:number,decode:readonly number[]|null):Rgb[]|null{
  const max=(1<<bits)-1,defMin=0,defMax=cs.kind==='indexed'?max:1;
  if(decode!==null&&decode.length<2)throw new Error('Decode array');
  const minimum=decode?.[0]??defMin,maximum=decode?.[1]??defMax,step=f(f(maximum-minimum)/f(max)),isDefault=minimum===defMin&&maximum===defMax,stockGray=cs.kind==='gray';
  if(bits===1){if(isDefault&&stockGray)return null;const zero=rgbOf(cs,minimum),one=cs.kind==='indexed'&&cs.hival===0?[0,0,0]as const:rgbOf(cs,f(minimum+step));if(zero.every(v=>v===0)&&one.every(v=>v===255))return null;return[zero,one];}
  if(bits===8&&isDefault&&stockGray)return null;
  return Array.from({length:1<<bits},(_,i)=>rgbOf(cs,f(minimum+f(step*f(i)))));
}
export function sample(row:Uint8Array,index:number,bpc:number):number{if(bpc===8)return row[index]!;const position=index*bpc;return(row[Math.floor(position/8)]!>>>(8-bpc-position%8))&((1<<bpc)-1);}
