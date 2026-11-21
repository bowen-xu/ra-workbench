// Complete docling-pdf/src/scanned.rs browser scanned assembly facade (MIT).
import {DoclingDocument,type Node} from './document.mts';
import {labelThreshold,type Region} from './layout/types.mts';
import {PdfPage,type TextCell} from './pdfium-backend/page.mts';
import * as assembly from './assembly.mts';
import type {TableGrid} from './assembly/tables.mts';
export type AssembledPage=[Node[],[string,string][]];
export function refineRegions(input:Region[],cells:readonly TextCell[],pageW:number,pageH:number):Region[]{
  const regions=input.filter(r=>r.score>=labelThreshold(r.label));assembly.dropFullPagePictures(regions,pageW,pageH);const resolved=assembly.resolve(regions);assembly.addOrphanRegions(resolved,cells);assembly.dropFalsePictures(resolved,cells,pageW,pageH);assembly.dropContainedRegulars(resolved);return resolved;
}
export function dropDuplicateTextClaims(regions:Region[],cells:readonly TextCell[]):Region[]{
  const f=Math.fround,textLike=(r:Region):boolean=>['text','list_item','section_header'].includes(r.label);
  const claimed=regions.map(r=>cells.flatMap((c,i)=>{const area=Math.max(f(f(c.r-c.l)*f(c.b-c.t)),1),iw=Math.max(0,f(Math.min(c.r,r.r)-Math.max(c.l,r.l))),ih=Math.max(0,f(Math.min(c.b,r.b)-Math.max(c.t,r.t)));return f(f(iw*ih)/area)>.5?[i]:[];})),drop=regions.map(()=>false);
  for(let a=0;a<regions.length;a++){if(!textLike(regions[a]!)||!claimed[a]!.length)continue;for(let b=0;b<regions.length;b++){
    if(a===b||drop[b]||!textLike(regions[b]!))continue;if(!claimed[a]!.every(i=>claimed[b]!.includes(i)))continue;
    const identical=claimed[a]!.length===claimed[b]!.length,sa=regions[a]!.score,sb=regions[b]!.score;
    if(identical&&(sa>sb||(sa===sb&&b>a)))continue;drop[a]=true;break;
  }}return regions.filter((_,i)=>!drop[i]);
}
export function assemblePage(page:PdfPage,regions:Region[]):AssembledPage{return assemblePageWithTables(page,regions,[]);}
export function assemblePageWithTables(page:PdfPage,regions:Region[],tables:(TableGrid|null)[]):AssembledPage{tables.length=Math.min(tables.length,regions.length);while(tables.length<regions.length)tables.push(null);const [nodes,links]=assembly.assemblePage(page,regions,tables,regions.map(()=>null),null);return [nodes.slice(),links.map(link=>[link[0],link[1]] as [string,string])];}
export function finishDocument(name:string,pages:AssembledPage[]):DoclingDocument{const document=new DoclingDocument(name);pages.forEach(([nodes,links],i)=>{assembly.stampPageNo(nodes,i+1);document.nodes.push(...nodes);document.links.push(...links);});assembly.mergeContinuations(document.nodes);return document;}
