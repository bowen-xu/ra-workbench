// Port of docling-pdf/src/textparse.rs progressive document repairs (MIT).
import { loadPdfDocument } from '../pdf/object-parser.mts';
import type { PdfDocument } from '../pdf/object-model.mts';
export class OpenError extends Error { constructor(readonly kind:'Unreadable'|'Password'){super(kind);this.name='OpenError';} }
export async function loadDocument(bytes:Uint8Array):Promise<PdfDocument|null>{try{return await openDocument(bytes,null);}catch{return null;}}
export async function openDocument(bytes:Uint8Array,password:string|null):Promise<PdfDocument>{
  const doc=await loadDocumentRaw(bytes,password);if(!doc){if(password!==null){const without=await loadDocumentRaw(bytes,null);if(without?.isEncrypted())throw new OpenError('Password');}throw new OpenError('Unreadable');}if(doc.isEncrypted())throw new OpenError('Password');return doc;
}
export async function loadDocumentRaw(bytes:Uint8Array,password:string|null):Promise<PdfDocument|null>{
  let fallback:PdfDocument|null=null;
  const attempt=async(data:Uint8Array):Promise<PdfDocument|null>=>{try{const doc=await loadPdfDocument(data,{password});if(Array.from(doc.getPages().values()).slice(0,4).some(pid=>doc.getPageContent(pid).length>0))return doc;fallback??=doc;}catch{}return null;};
  const first=await attempt(bytes);if(first)return first;
  let fixed:Uint8Array|null=null;try{fixed=padShortXrefEntries(bytes);}catch{}
  if(fixed){const xref=await attempt(fixed);if(xref)return xref;}
  return(await attempt(fixStreamLengths(fixed??bytes)))??fallback;
}
export async function xrefRepairStatus(bytes:Uint8Array):Promise<string>{
  try{await loadPdfDocument(bytes,{password:null});return'loads unaided; no repair needed';}catch{}
  let fixed:Uint8Array;try{fixed=padShortXrefEntries(bytes);}catch(why){return`repair declined — ${String(why)}`;}
  try{await loadPdfDocument(fixed,{password:null});return'repaired: cross-reference entries padded to 20 bytes';}catch(e){return`padded the entries, but it still will not load: ${String(e)}`;}
}
function find(bytes:Uint8Array,needle:Uint8Array,start=0,end=bytes.length):number{
  outer:for(let i=start;i+needle.length<=end;i++){for(let j=0;j<needle.length;j++)if(bytes[i+j]!==needle[j])continue outer;return i;}return-1;
}
const ascii=(s:string):Uint8Array=>new TextEncoder().encode(s);
export function fixStreamLengths(bytes:Uint8Array):Uint8Array{
  const out=bytes.slice(),stream=ascii('stream'),endstream=ascii('endstream'),length=ascii('/Length');let i=0;
  while(true){const kw=find(out,stream,i);if(kw<0)break;i=kw+6;if(kw>=3&&out[kw-3]===101&&out[kw-2]===110&&out[kw-1]===100)continue;
    let data=kw+6;if(out[data]===13&&out[data+1]===10)data+=2;else if(out[data]===10||out[data]===13)++data;
    const end=find(out,endstream,data);if(end<0)continue;
    let dictStart=0;for(let k=kw-1;k>=0;k--)if(out[k]===60){dictStart=k;break;}
    const lrel=find(out,length,dictStart,kw);if(lrel<0)continue;let d=lrel+7;while(out[d]===32)++d;
    let digits=0;while(d+digits<out.length&&out[d+digits]!>=48&&out[d+digits]!<=57)++digits;if(!digits)continue;
    const declared=BigInt(Buffer.from(out.subarray(d,d+digits)).toString('ascii')),actual=end-data,replacement=ascii(String(actual));if(BigInt(actual)===declared||replacement.length>digits)continue;
    out.fill(32,d,d+digits);out.set(replacement,d);
  }return out;
}
export function padShortXrefEntries(bytes:Uint8Array):Uint8Array{
  const starts:number[]=[];for(let i=0;i<Math.max(0,bytes.length-4);i++)if(bytes[i]===120&&bytes[i+1]===114&&bytes[i+2]===101&&bytes[i+3]===102&&(i===0||bytes[i-1]===10||bytes[i-1]===13))starts.push(i);
  if(!starts.length)throw'no classic `xref` section (an xref stream?)';if(starts.length>1)throw'more than one xref section (incremental update)';const xref=starts[0]!;
  let last=-1;for(let i=0;i+3<=bytes.length;i++)if(bytes[i]===111&&bytes[i+1]===98&&bytes[i+2]===106)last=i;if(last<0)throw'no objects found';if(last>xref)throw'an object follows the xref — padding would move it';
  const parts:Uint8Array[]=[bytes.subarray(0,xref),ascii('xref\n')];let i=xref+4;
  const skip=():void=>{while(bytes[i]===13||bytes[i]===10||bytes[i]===32)++i;};
  for(;;){skip();if(find(bytes,ascii('trailer'),i,i+7)===i){parts.push(bytes.subarray(i));return Buffer.concat(parts);}
    let end=i;while(end<bytes.length&&bytes[end]!==10&&bytes[end]!==13)++end;if(end===bytes.length)throw'subsection header runs off the end';
    let header:string;try{header=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(i,end)).trim();}catch{throw'subsection header is not text';}
    const tokens=header.split(/\s+/u),count=tokens[1];if(count===undefined||!/^\+?\d+$/.test(count))throw'unparseable subsection header';const n=Number(count);if(tokens.length!==2||n===0)throw'unexpected subsection header shape';
    parts.push(ascii(header+'\n'));i=end;
    for(let j=0;j<n;j++){skip();if(i+18>bytes.length)throw'xref entry runs off the end';const entry=bytes.subarray(i,i+18),digit=(c:number):boolean=>c>=48&&c<=57;
      if(!Array.from(entry.subarray(0,10)).every(digit)||entry[10]!==32||!Array.from(entry.subarray(11,16)).every(digit)||entry[16]!==32||(entry[17]!==110&&entry[17]!==102))throw'xref entry is not `nnnnnnnnnn ggggg n`';
      parts.push(entry,ascii(' \n'));i+=18;}
  }
}
