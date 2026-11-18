// Port of docling-pdf/src/textparse.rs parsed font/metrics (MIT).
import { parseFontStyle, type FontStyle } from '../font-style.mts';
import { widthsFor } from '../std14.mts';
import { dictionary, deref, number, nameText, keyBytes, type PdfDictionary, type PdfDocument } from '../pdf/object-model.mts';
import { baseFontName, glyphNameToChar, simpleEncodingTable } from './encodings.mts';
import { decomposeLigatures, parseToUnicode } from './cmap.mts';
import { hashByteSlice } from './font-hash.mts';
export class Font {
  constructor(readonly twoByte:boolean,readonly toUnicode:Map<number,string>,readonly widths:Map<number,number>,readonly defaultWidth:number,
    readonly simpleEncoding:Map<number,string>|null,readonly fallbackNames:Map<number,string>,readonly programEncoding:Map<number,string>,
    readonly ascent:number,readonly descent:number,readonly hash:bigint,readonly style:FontStyle){}
  decodeCode(code:number):[string|null,number]{
    const w=this.widths.get(code)??this.defaultWidth,s=this.toUnicode.get(code);if(s!==undefined)return[decomposeLigatures(s),w];
    if(!this.twoByte){const name=this.fallbackNames.get(code&255);if(name!==undefined)return['/'+name,w];const ch=this.simpleEncoding?.get(code&255);if(ch!==undefined)return[ch,w];const p=this.programEncoding.get(code&255);if(p!==undefined)return[decomposeLigatures(p),w];}
    return[null,w];
  }
}
export function sanitizerFontName(doc:PdfDocument,fdict:PdfDictionary,twoByte:boolean):Uint8Array {
  const descriptor=(owner:PdfDictionary):Uint8Array|null=>{const fd=dictionary(doc,owner.get('FontDescriptor')),name=deref(doc,fd?.get('FontName'));return name?.kind==='name'?name.value:null;};
  const direct=descriptor(fdict);if(direct)return direct;
  if(twoByte){const descendants=deref(doc,fdict.get('DescendantFonts')),owner=descendants?.kind==='array'?dictionary(doc,descendants.value[0]):null,n=owner?descriptor(owner):null;if(n)return n;}
  for(const key of ['Name','BaseFont']){const obj=deref(doc,fdict.get(key));if(obj?.kind==='name')return obj.value;}
  return new TextEncoder().encode('null');
}
export function parseFont(doc:PdfDocument,resourceName:Uint8Array,fdict:PdfDictionary):Font {
  const twoByte=nameText(fdict.get('Subtype'))==='Type0';let toUnicode=new Map<number,string>();
  const stream=deref(doc,fdict.get('ToUnicode'));if(stream?.kind==='stream'){const data=doc.decompressStream(stream.value);if(data)toUnicode=parseToUnicode(data);}
  const [widths,rawDefault]=twoByte?cidWidths(doc,fdict):simpleWidths(doc,fdict);let defaultWidth=rawDefault;
  const encoding=twoByte?null:simpleEncodingTable(doc,fdict);
  if(!twoByte&&widths.size===0&&defaultWidth===0){const base=baseFontName(fdict),std14=base?widthsFor(base):null;if(std14){if(encoding)for(const [code,ch] of encoding){const w=std14.width(ch);if(w!==null)widths.set(code,w);}defaultWidth=500;}}
  const [ascent,descent]=fontAscentDescent(doc,fdict,twoByte);
  return new Font(twoByte,toUnicode,widths,defaultWidth,encoding,twoByte?new Map():differencesGidNames(doc,fdict),twoByte?new Map():type1ProgramEncoding(doc,fdict),ascent,descent,hashByteSlice(sanitizerFontName(doc,fdict,twoByte)),parseFontStyle(new TextDecoder('utf-8',{ignoreBOM:true}).decode(baseFontName(fdict)??resourceName)));
}
function u32(n:number):number{return Math.min(0xffff_ffff,Math.max(0,Math.trunc(n)));}
export function simpleWidths(doc:PdfDocument,fdict:PdfDictionary):[Map<number,number>,number]{
  const map=new Map<number,number>(),firstObj=fdict.get('FirstChar'),first=firstObj?.kind==='integer'?Number(BigInt.asUintN(32,firstObj.value)):0;
  const widths=deref(doc,fdict.get('Widths'));if(widths?.kind==='array')widths.value.forEach((obj,i)=>{const w=number(obj);if(w!==null)map.set((first+i)>>>0,w);});
  const desc=dictionary(doc,fdict.get('FontDescriptor'));return[map,number(desc?.get('MissingWidth'))??0];
}
export function cidWidths(doc:PdfDocument,fdict:PdfDictionary):[Map<number,number>,number]{
  const map=new Map<number,number>(),descendants=deref(doc,fdict.get('DescendantFonts')),desc=descendants?.kind==='array'?dictionary(doc,descendants.value[0]):null;if(!desc)return[map,1000];
  const dw=number(desc.get('DW'))??1000,w=deref(doc,desc.get('W'));
  if(w?.kind==='array')for(let i=0;i<w.value.length;){const c=number(w.value[i]),next=w.value[i+1];if(c===null||!next)break;
    if(next.kind==='array'){next.value.forEach((obj,k)=>{const v=number(obj);if(v!==null)map.set((u32(c)+k)>>>0,v);});i+=2;}
    else{const last=number(next),v=number(w.value[i+2]);if(last!==null&&v!==null)for(let cid=u32(c);cid<=u32(last);cid++)map.set(cid,v);i+=3;}
  }return[map,dw];
}
export function fontAscentDescent(doc:PdfDocument,fdict:PdfDictionary,twoByte:boolean):[number,number]{
  const descendants=deref(doc,fdict.get('DescendantFonts')),owner=twoByte?(descendants?.kind==='array'?dictionary(doc,descendants.value[0]):null):fdict,fd=owner?dictionary(doc,owner.get('FontDescriptor')):null;
  const asc=Math.fround(number(fd?.get('Ascent'))??750),desc=Math.fround(number(fd?.get('Descent'))??-250);return asc-desc<=1?[750,-250]:[asc,desc];
}
export function differencesGidNames(doc:PdfDocument,fdict:PdfDictionary):Map<number,string>{
  const map=new Map<number,string>(),enc=deref(doc,fdict.get('Encoding'));if(enc?.kind!=='dictionary')return map;const diffs=deref(doc,enc.value.get('Differences'));if(diffs?.kind!=='array')return map;
  let code=0;for(const el of diffs.value){if(el.kind==='integer')code=Number(BigInt.asUintN(8,el.value));else if(el.kind==='name'){if(glyphNameToChar(el.value)===null&&isGidName(el.value))map.set(code,new TextDecoder('utf-8',{ignoreBOM:true}).decode(el.value));code=(code+1)&255;}}return map;
}
export function type1ProgramEncoding(doc:PdfDocument,fdict:PdfDictionary):Map<number,string>{
  const map=new Map<number,string>(),desc=dictionary(doc,fdict.get('FontDescriptor')),stream=deref(doc,desc?.get('FontFile'));if(stream?.kind!=='stream')return map;const data=doc.decompressStream(stream.value);if(!data)return map;
  const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(data),end=text.indexOf('eexec'),toks=(end<0?text:text.slice(0,end)).split(/\s+/u);
  for(let i=0;i+3<toks.length;i++){const a=toks[i]!,b=toks[i+1]!,c=toks[i+2]!,d=toks[i+3]!;if(a==='dup'&&d==='put'&&/^\+?\d+$/.test(b)&&c.startsWith('/')){const code=Number(b);if(code<=255){const ch=glyphNameToChar(new TextEncoder().encode(c.slice(1)));if(ch!==null)map.set(code,ch);}}}return map;
}
export function isGidName(name:Uint8Array):boolean {
  let s:string;try{s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(name);}catch{return false;}
  if(s.startsWith('afii')||s.startsWith('uni'))return false;
  for(const prefix of ['g','G','cid','CID','glyph','index'])if(s.startsWith(prefix)&&/^\d+$/.test(s.slice(prefix.length)))return true;
  return /^[A-Za-z]{1,3}\d{3,}$/.test(s);
}
