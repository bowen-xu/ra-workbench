// Complete original docling-pdf/src/info.rs production Info dictionary reader.
import {openDocument} from './textparse.mts';
import {dictionary,deref,keyBytes,type PdfDictionary,type PdfDocument} from './pdf/object-model.mts';
export async function documentInfo(bytes:Uint8Array,password:string|null):Promise<[string,string][]> {
  let doc:PdfDocument;try{doc=await openDocument(bytes,password);}catch{return[];}
  const info=dictionary(doc,doc.trailer.get('Info'));return info?entries(info,doc):[];
}
function entries(info:PdfDictionary,doc:PdfDocument):[string,string][]{
  const out:[string,string][]=[];for(const[key,value]of info){const v=deref(doc,value);if(!v)continue;let text:string;
    switch(v.kind){case'string':text=decodeText(v.value);break;case'name':text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(v.value);break;case'integer':text=String(v.value);break;case'real':text=String(Math.fround(v.value));break;case'boolean':text=String(v.value);break;default:continue;}
    text=text.trim();if(!text)continue;const decodedKey=new TextDecoder('utf-8',{ignoreBOM:true}).decode(keyBytes(key));if(decodedKey.endsWith('Date'))text=pdfDateToIso(text)??text;out.push([decodedKey,text]);
  }return out;
}
export function decodeText(bytes:Uint8Array):string{
  if(bytes.length>=2&&bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder('utf-16be',{ignoreBOM:true}).decode(bytes.subarray(2,bytes.length-bytes.length%2));
  if(bytes.length>=2&&bytes[0]===0xff&&bytes[1]===0xfe)return new TextDecoder('utf-16le',{ignoreBOM:true}).decode(bytes.subarray(2,bytes.length-bytes.length%2));
  if(bytes.length>=3&&bytes[0]===0xef&&bytes[1]===0xbb&&bytes[2]===0xbf)return new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes.subarray(3));
  try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{return Array.from(bytes,b=>String.fromCodePoint(b)).join('');}
}
export function pdfDateToIso(value:string):string|null{
  let s=value.trim();if(s.startsWith('D:'))s=s.slice(2);const digits=s.match(/^[0-9]*/)?.[0]??'';if(digits.length<4)return null;
  const rest=s.slice(digits.length),part=(from:number,len:number):string|null=>from+len<=digits.length?digits.slice(from,from+len):null;
  let out=part(0,4)!;const m=part(4,2);if(m!==null){out+='-'+m;const d=part(6,2);if(d!==null){out+='-'+d;const h=part(8,2);if(h!==null){out+='T'+h+':'+(part(10,2)??'00')+':'+(part(12,2)??'00');const tail=rest.replace(/'+$/,'');if(tail==='Z')out+='Z';else if(tail[0]==='+'||tail[0]==='-'){const off=tail.slice(1).replace(/[^0-9]/g,'');if(off.length>=2)out+=tail[0]+off.slice(0,2)+':'+(off.length>=4?off.slice(2,4):'00');}}}}
  return out;
}
