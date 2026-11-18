// Complete docling-pdf/src/heading_hierarchy.rs production stage (MIT).
// Marker, style and bookmark algorithms retain their original separate passes.
import type {Node,Box4} from './document.mts';
import type {OutlineItem} from './outline.mts';
import {HeadingHierarchyOptions,type GlyphStyle,type HeadingRef} from './heading-hierarchy/types.mts';
import {inferFromBookmarks} from './heading-hierarchy/bookmarks.mts';
import {inferFromNumbering} from './heading-hierarchy/markers.mts';
import {inferFromStyle} from './heading-hierarchy/style.mts';
export {HeadingHierarchyOptions,type GlyphStyle} from './heading-hierarchy/types.mts';
export {inferFromBookmarks} from './heading-hierarchy/bookmarks.mts';
function collect(nodes:readonly Node[],withListItems:boolean):HeadingRef[]{
  const out:HeadingRef[]=[];let pageNo=0,pageW=0,pageH=0;
  const denorm=(loc:Box4):Box4|null=>pageW>0&&pageH>0?[Math.fround(Math.fround(loc[0]/512)*pageW),Math.fround(Math.fround(loc[1]/512)*pageH),Math.fround(Math.fround(loc[2]/512)*pageW),Math.fround(Math.fround(loc[3]/512)*pageH)]:null;
  for(const[idx,node]of nodes.entries()){
    switch(node.kind){
      case'pageInfo':pageNo=node.pageNo;pageW=node.width;pageH=node.height;break;
      case'located':if(node.inner.kind==='heading')out.push({nodeIdx:idx,text:node.inner.text,pageNo,bboxPoints:denorm(node.location),isListItem:false});break;
      case'heading':out.push({nodeIdx:idx,text:node.text,pageNo,bboxPoints:null,isListItem:false});break;
      case'listItem':if(withListItems)out.push({nodeIdx:idx,text:node.ordered?`${node.number}. ${node.text}`:node.text,pageNo,bboxPoints:node.location?denorm(node.location):null,isListItem:true});break;
      default:break;
    }
  }return out;
}
export function headingPages(nodes:readonly Node[]):number[]{return[...new Set(collect(nodes,false).map(h=>h.pageNo))].filter(p=>p>0).sort((a,b)=>a-b);}
export function apply(nodes:Node[],outline:readonly OutlineItem[],glyphStyles:ReadonlyMap<number,readonly GlyphStyle[]>,options:HeadingHierarchyOptions):void{
  if(!options.enabled)return;const bookmarkLevels=new Map<number,number>();
  if(options.useBookmarks&&outline.length){const candidates=collect(nodes,true),matched=inferFromBookmarks(candidates,outline,options);for(const[candIdx,level]of matched){const cand=candidates[candIdx]!;if(cand.isListItem)promoteListItem(nodes,cand.nodeIdx,cand.text);bookmarkLevels.set(cand.nodeIdx,level);}}
  const headings=collect(nodes,false);if(!headings.length)return;const levels=new Map<number,number>();
  headings.forEach((h,i)=>{const level=bookmarkLevels.get(h.nodeIdx);if(level!==undefined)levels.set(i,level);});
  if(options.useNumbering)for(const[i,level]of inferFromNumbering(headings.map(h=>h.text),options))if(!levels.has(i))levels.set(i,level);
  if(options.useStyle&&glyphStyles.size)for(const[i,level]of inferFromStyle(headings,glyphStyles,options))if(!levels.has(i))levels.set(i,level);
  headings.forEach((h,i)=>{const level=levels.get(i);if(level===undefined)return;const semantic=Math.max(1,Math.min(level,Math.max(options.maxLevel,1))),rendered=Math.min(semantic+1,255);setHeadingLevel(nodes[h.nodeIdx]!,rendered);});
}
function setHeadingLevel(node:Node,newLevel:number):void{if(node.kind==='heading')node.level=newLevel;else if(node.kind==='located'&&node.inner.kind==='heading')node.inner.level=newLevel;}
function promoteListItem(nodes:Node[],idx:number,text:string):void{
  const node=nodes[idx];if(node?.kind!=='listItem')return;const wasFirst=node.firstInList,location=node.location,heading:Node={kind:'heading',level:2,text};
  nodes[idx]=location?{kind:'located',location,inner:heading}:heading;
  if(wasFirst){const next=nodes[idx+1];if(next?.kind==='listItem')next.firstInList=true;}
}
