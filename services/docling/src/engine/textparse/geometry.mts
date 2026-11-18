// Port of docling-pdf/src/textparse.rs display-box and paint filters (MIT).
import { array, deref, dictionary, number, reference, type ObjectId, type PdfDocument } from '../pdf/object-model.mts';
import type { Glyph } from '../pdfium-backend/glyph.mts';
import type { TextCell } from '../pdfium-backend/page.mts';
export class PageBox {constructor(readonly l:number,readonly b:number,readonly w:number,readonly h:number){}top():number{return Math.fround(this.b+this.h);}}
function inheritedRect(doc:PdfDocument,pageId:ObjectId,key:string):[number,number,number,number]|null{
  let id=pageId;for(let i=0;i<32;i++){const d=dictionary(doc.getObject(id));if(!d)return null;const a=array(deref(doc,d.get(key)));if(a){const v=a.map(number).filter((x):x is number=>x!==null).map(Math.fround);return v.length===4&&v.every(Number.isFinite)?[Math.min(v[0]!,v[2]!),Math.min(v[1]!,v[3]!),Math.max(v[0]!,v[2]!),Math.max(v[1]!,v[3]!)]:null;}const parent=reference(d.get('Parent'));if(!parent)return null;id=parent;}return null;
}
export function pageBox(doc:PdfDocument,id:ObjectId):PageBox{
  const nonempty=(r:readonly number[]):boolean=>r[2]!>r[0]!&&r[3]!>r[1]!;
  const m=inheritedRect(doc,id,'MediaBox'),media=m&&nonempty(m)?m:[0,0,612,792];
  const c=inheritedRect(doc,id,'CropBox'),clipped=c?[Math.max(c[0],media[0]!),Math.max(c[1],media[1]!),Math.min(c[2],media[2]!),Math.min(c[3],media[3]!)]:null,crop=clipped&&nonempty(clipped)?clipped:media;
  return new PageBox(crop[0]!,crop[1]!,Math.fround(crop[2]!-crop[0]!),Math.fround(crop[3]!-crop[1]!));
}
export function pageSize(doc:PdfDocument,id:ObjectId):[number,number]{const b=pageBox(doc,id);return[b.w,b.h];}
export function onPage(g:Glyph,w:number,h:number):boolean{
  const [l,b,r,t]=[g.ll,g.lb,g.lr,g.lt].every(Number.isFinite)?[g.ll,g.lb,g.lr,g.lt]:[g.l,g.b,g.r,g.t];
  if(![l,b,r,t].every(Number.isFinite))return true;return l>=-1e-3&&b>=-1e-3&&r<=Math.fround(w+1e-3)&&t<=Math.fround(h+1e-3);
}
export function dropOverpaintedCells(cells:TextCell[]):void{
  const paint=cells.map(()=>false);
  for(let i=0;i<cells.length;i++)for(let j=0;j<cells.length;j++){const a=cells[i]!,b=cells[j]!;if(i===j||a.text===b.text)continue;
    const vo=Math.max(0,Math.fround(Math.min(a.b,b.b)-Math.max(a.t,b.t)));if(vo<Math.fround(.6*Math.min(Math.fround(a.b-a.t),Math.fround(b.b-b.t))))continue;
    const ho=Math.max(0,Math.fround(Math.min(a.r,b.r)-Math.max(a.l,b.l)));if(ho>=Math.fround(.8*Math.fround(a.r-a.l))&&Math.fround(a.r-a.l)<=Math.fround(b.r-b.l)){paint[i]=true;paint[j]=true;}}
  let out=0;for(let i=0;i<cells.length;i++)if(!paint[i])cells[out++]=cells[i]!;cells.length=out;
}
