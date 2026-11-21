// Original raster/filters.rs production chain/predictors (MIT).
import {Unzlib} from 'fflate';
import {deref, nameText, type PdfDocument, type PdfDictionary, type PdfObject} from '../pdf/object-model.mts';
export interface ImageCodec{name:string;parms:PdfDictionary|null;}
export class Unsupported extends Error{constructor(readonly kind:'Filter'|'Predictor'|'Corrupt',readonly value:string|bigint){super(`${kind}(${String(value)})`);}}
export type FilterChain=readonly(readonly[string,PdfDictionary|null])[];
const resolve=(doc:PdfDocument,o:PdfObject|undefined):PdfObject|null=>deref(doc,o)??o??null;
const int=(doc:PdfDocument,o:PdfObject|undefined,fallback:bigint):bigint=>{const v=resolve(doc,o);return v?.kind==='integer'?v.value:fallback;};
export function filters(doc:PdfDocument,dict:PdfDictionary):[string,PdfDictionary|null][]{
  const short=dict.get('F'),raw=resolve(doc,dict.get('Filter')??(short?.kind==='string'?undefined:short));
  const names=raw?.kind==='name'?[nameText(raw)]:raw?.kind==='array'?raw.value.flatMap(v=>{const value=resolve(doc,v);return value?.kind==='name'?[nameText(value)]:[];}):[];
  const p=resolve(doc,dict.get('DecodeParms')??dict.get('DP'));
  const parms=p?.kind==='dictionary'?[p.value]:p?.kind==='array'?p.value.map(v=>{const value=resolve(doc,v);return value?.kind==='dictionary'?value.value:null;}):[];
  return names.map((name,i)=>[name,parms[i]??null]);
}
export function apply(doc:PdfDocument,data:Uint8Array,chain:FilterChain):[Uint8Array,ImageCodec|null]{
  let current: Uint8Array<ArrayBufferLike> = new Uint8Array(data);
  for(const[name,parms]of chain)switch(name){
    case'FlateDecode':case'Fl':current=predictor(doc,inflate(current),parms);break;
    case'LZWDecode':case'LZW':current=predictor(doc,lzw(current,parms===null||int(doc,parms.get('EarlyChange'),1n)!==0n),parms);break;
    case'RunLengthDecode':case'RL':current=runLength(current);break;
    case'ASCII85Decode':case'A85':current=ascii85(current);break;
    case'ASCIIHexDecode':case'AHx':current=asciiHex(current);break;
    case'DCTDecode':case'DCT':case'JPXDecode':case'JBIG2Decode':case'CCITTFaxDecode':case'CCF':return[current,{name:name==='DCT'?'DCTDecode':name==='CCF'?'CCITTFaxDecode':name,parms}];
    default:throw new Unsupported('Filter',name);
  }return[current,null];
}
export function inflate(data:Uint8Array):Uint8Array{
  const pieces:Uint8Array[]=[];const decoder=new Unzlib(chunk=>pieces.push(chunk.slice()));
  try{decoder.push(data,true);}catch{/* Original damaged stream retains every already-yielded chunk. */}
  const out=new Uint8Array(pieces.reduce((n,p)=>n+p.length,0));let offset=0;for(const piece of pieces){out.set(piece,offset);offset+=piece.length;}return out;
}
/** The original weezl adapter's MSB PDF LZW and TIFF EarlyChange convention.
 * Stop at error while retaining emitted bytes; dictionary clears reset width. */
export function lzw(data:Uint8Array,earlyChange:boolean):Uint8Array{
  let position=0,width=9,next=258,previous:Uint8Array|null=null;const table:Uint8Array[]=[],out:number[]=[];
  const reset=():void=>{table.length=258;for(let i=0;i<256;i++)table[i]=Uint8Array.of(i);width=9;next=258;previous=null;};reset();
  const code=():number|null=>{if(position+width>data.length*8)return null;let v=0;for(let i=0;i<width;i++,position++)v=(v<<1)|((data[position>>>3]!>>>(7-position%8))&1);return v;};
  for(;;){const value=code();if(value===null||value===257)break;if(value===256){reset();continue;}
    let entry=table[value];if(entry===undefined){if(value!==next||previous===null)break;entry=new Uint8Array(previous.length+1);entry.set(previous);entry[previous.length]=previous[0]!;}
    for(const byte of entry)out.push(byte);
    if(previous!==null&&next<4096){const joined=new Uint8Array(previous.length+1);joined.set(previous);joined[previous.length]=entry[0]!;table[next++]=joined;if(width<12&&next+(earlyChange?1:0)===(1<<width))width++;}previous=entry;
  }return Uint8Array.from(out);
}
export function runLength(data:Uint8Array):Uint8Array{const out:number[]=[];let i=0;while(i<data.length){const length=data[i++]!;if(length===128)break;if(length<=127){const end=Math.min(data.length,i+length+1);for(;i<end;i++)out.push(data[i]!);}else{const byte=data[i++];if(byte!==undefined)for(let n=0;n<257-length;n++)out.push(byte);}}return Uint8Array.from(out);}
export function asciiHex(data:Uint8Array):Uint8Array{const out:number[]=[];let high:number|null=null;for(const c of data){if(c===62)break;const v=c>=48&&c<=57?c-48:c>=97&&c<=102?c-87:c>=65&&c<=70?c-55:null;if(v===null)continue;if(high===null)high=v;else{out.push((high<<4)|v);high=null;}}if(high!==null)out.push(high<<4);return Uint8Array.from(out);}
export function ascii85(data:Uint8Array):Uint8Array{
  const out:number[]=[],group:number[]=[];let i=data[0]===60&&data[1]===126?2:0;
  const value=():number=>group.reduce((v,d)=>(Math.imul(v,85)+d)>>>0,0);
  const push=(v:number,count:number):void=>{for(let n=0;n<count;n++)out.push((v>>>(24-8*n))&255);};
  for(;i<data.length;i++){const c=data[i]!;if(c===126)break;if(c===122&&group.length===0)out.push(0,0,0,0);else if(c>=33&&c<=117){group.push(c-33);if(group.length===5){push(value(),4);group.length=0;}}}
  if(group.length){const count=group.length;while(group.length<5)group.push(84);push(value(),count-1);}return Uint8Array.from(out);
}
export function predictor(doc:PdfDocument,data:Uint8Array,parms:PdfDictionary|null):Uint8Array{
  if(parms===null)return data;
  const integer=(key:string,fallback:bigint):bigint=>int(doc,parms.get(key),fallback),pred=integer('Predictor',1n);if(pred<=1n)return data;
  const positive=(key:string,fallback:bigint):number=>Number(integer(key,fallback)>0n?integer(key,fallback):1n);
  const colors=positive('Colors',1n),bpc=positive('BitsPerComponent',8n),columns=positive('Columns',1n),bpp=Math.max(1,Math.ceil(colors*bpc/8)),rowLength=Math.ceil(colors*bpc*columns/8);
  if(pred===2n){if(bpc!==8)throw new Unsupported('Predictor',pred);for(let start=0;start+rowLength<=data.length;start+=rowLength)for(let i=bpp;i<rowLength;i++)data[start+i]=(data[start+i]!+data[start+i-bpp]!)&255;return data;}
  if(pred<10n||pred>15n)throw new Unsupported('Predictor',pred);
  const rows:Uint8Array[]=[],previous=new Uint8Array(rowLength);
  for(let offset=0;offset<data.length;offset+=rowLength+1){const filter=data[offset]!,current=new Uint8Array(rowLength);current.set(data.subarray(offset+1,Math.min(data.length,offset+1+rowLength)));
    for(let i=0;i<rowLength;i++){const a=i>=bpp?current[i-bpp]!:0,b=previous[i]!,c=i>=bpp?previous[i-bpp]!:0,x=current[i]!;let add:number;
      switch(filter){case 0:add=0;break;case 1:add=a;break;case 2:add=b;break;case 3:add=Math.floor((a+b)/2);break;case 4:{const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);add=pa<=pb&&pa<=pc?a:pb<=pc?b:c;break;}default:throw new Unsupported('Corrupt','PNG predictor row filter');}current[i]=(x+add)&255;
    }rows.push(current);previous.set(current);
  }
  const out=new Uint8Array(rows.length*rowLength);rows.forEach((row,i)=>out.set(row,i*rowLength));return out;
}
