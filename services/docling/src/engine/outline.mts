// Port of docling-pdf/src/outline.rs (MIT; see THIRD_PARTY_NOTICES.md).
import { pageBox } from './textparse.mts';
import { loadPdfDocument } from './pdf/object-parser.mts';
import { array, deref, dictionary, idKey, nameText, number, reference, stringBytes, type PdfDocument, type PdfDictionary, type PdfObject } from './pdf/object-model.mts';
export interface OutlineItem { title: string; level: number; pageNo: number | null; yTop: number | null }
const MAX_OUTLINE_ITEMS=10_000;
export async function extractOutline(bytes: Uint8Array): Promise<OutlineItem[]> {
  let doc:PdfDocument;try{doc=await loadPdfDocument(bytes,{password:null});}catch{return [];}
  const catalog=dictionary(doc,doc.trailer.get('Root'));if(!catalog)return [];
  const outlines=dictionary(doc,catalog.get('Outlines')),first=reference(outlines?.get('First'));if(!first)return [];
  const pageIndex=new Map(Array.from(doc.getPages(),([no,id])=>[idKey(id),no]));
  const items:OutlineItem[]=[],visited=new Set<string>(),stack:[readonly [number,number],number][]=[[first,0]];
  while(stack.length){
    const [id,level]=stack.pop()!;
    if(items.length>=MAX_OUTLINE_ITEMS){console.debug(`docling-pdf: outline truncated at ${MAX_OUTLINE_ITEMS} entries`);break;}
    const key=idKey(id);if(visited.has(key))continue;visited.add(key);
    const raw=doc.getObject(id),node=raw?.kind==='dictionary'?raw.value:null;if(!node)continue;
    const next=reference(node.get('Next'));if(next)stack.push([next,level]);
    const child=reference(node.get('First'));if(child)stack.push([child,level+1]);
    const title=textString(deref(doc,node.get('Title')))?.trim()??'';if(!title)continue;
    const [pageNo,yTop]=destination(doc,catalog,node,pageIndex);items.push({title,level,pageNo,yTop});
  }
  return items;
}
function destination(doc:PdfDocument,catalog:PdfDictionary,node:PdfDictionary,pageIndex:ReadonlyMap<string,number>):[number|null,number|null] {
  let dest=deref(doc,node.get('Dest'));
  if(!dest){const action=dictionary(doc,node.get('A'));const s=action?.get('S');if(action&&(s?.kind!=='name'||nameText(s)==='GoTo'))dest=deref(doc,action.get('D'));}
  if(!dest)return [null,null];
  let a:readonly PdfObject[]|null=null;
  if(dest.kind==='array')a=dest.value;
  else if(dest.kind==='name'||dest.kind==='string')a=namedDestination(doc,catalog,dest.value);
  return a?destArray(doc,a,pageIndex):[null,null];
}
function destArray(doc:PdfDocument,a:readonly PdfObject[],pageIndex:ReadonlyMap<string,number>):[number|null,number|null] {
  const page=a[0];if(!page)return[null,null];
  const id=reference(page),pageNo=id?(pageIndex.get(idKey(id))??null):page.kind==='integer'&&page.value>=0n?Number(page.value)+1:null;
  const view=nameText(a[1]),index=view==='XYZ'?3:view==='FitH'||view==='FitBH'?2:view==='FitR'?5:null;
  const y=index===null?null:number(a[index]);return[pageNo,y!==null&&id?Math.fround(pageBox(doc,id).top()-Math.fround(y)):null];
}
function namedDestination(doc:PdfDocument,catalog:PdfDictionary,name:Uint8Array):readonly PdfObject[]|null {
  const key=Buffer.from(name).toString('latin1');
  let value=deref(doc,dictionary(doc,catalog.get('Dests'))?.get(key));
  if(!value){const names=dictionary(doc,catalog.get('Names')),tree=deref(doc,names?.get('Dests'));if(tree)value=nameTreeLookup(doc,tree,name,0);}
  if(value?.kind==='array')return value.value;
  return value?.kind==='dictionary'?array(doc,value.value.get('D')):null;
}
function nameTreeLookup(doc:PdfDocument,obj:PdfObject,name:Uint8Array,depth:number):PdfObject|null {
  if(depth>16)return null;
  const d=dictionary(doc,obj);if(!d)return null;
  const pairs=array(doc,d.get('Names'));
  if(pairs)for(let i=0;i+1<pairs.length;i+=2){const k=stringBytes(pairs[i]);if(k&&Buffer.from(k).equals(name))return deref(doc,pairs[i+1]);}
  const kids=array(doc,d.get('Kids'));if(kids)for(const kid of kids){const result=nameTreeLookup(doc,kid,name,depth+1);if(result)return result;}
  return null;
}
function textString(obj:PdfObject|null):string|null {
  const bytes=stringBytes(obj);if(!bytes)return null;
  if(bytes.length>=2&&bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder('utf-16be',{ignoreBOM:true}).decode(bytes.subarray(2,bytes.length-(bytes.length%2)));
  return Array.from(bytes,b=>String.fromCodePoint(b)).join('');
}
