// Port of docling-pdf/src/textparse.rs content interpreter (MIT).
import { dictionary,deref,idKey,keyBytes,nameText,number,reference,type PdfDocument,type PdfDictionary,type ObjectId,type Content } from '../pdf/object-model.mts';
import { type Glyph } from '../pdfium-backend/glyph.mts';
import { type Ink,worthKeeping } from '../checkbox.mts';
import { Font,parseFont } from './font.mts';
import { codes } from './cmap.mts';
import { Mat,defaultTextState,type TextState } from './matrix.mts';
import { pageBox,onPage } from './geometry.mts';
export class DocCaches {readonly fonts=new Map<string,Font>();readonly forms=new Map<string,Content>();}
export function pageRes(doc:PdfDocument,id:ObjectId):PdfDictionary|null{const[inline,ids]=doc.getPageResources(id);if(inline)return inline;for(const id of ids){const d=dictionary(doc.getObject(id));if(d)return d;}return null;}
export function fontsFromRes(doc:PdfDocument,res:PdfDictionary,caches:DocCaches):Map<string,Font>{
  const map=new Map<string,Font>(),fd=dictionary(doc,res.get('Font'));if(!fd)return map;
  for(const[name,value]of fd){const ref=reference(value),key=ref?`${idKey(ref)}:${name}`:null;let font=key?caches.fonts.get(key):undefined;
    if(!font){const dict=dictionary(doc,value);if(!dict)continue;font=parseFont(doc,keyBytes(name),dict);if(key)caches.fonts.set(key,font);}map.set(name,font);
  }return map;
}
export function pageGlyphs(doc:PdfDocument,id:ObjectId):Glyph[]{return pageGlyphsAndInks(doc,id,new DocCaches())[0];}
export function pageGlyphsCached(doc:PdfDocument,id:ObjectId,caches:DocCaches):Glyph[]{return pageGlyphsAndInks(doc,id,caches)[0];}
export function pageGlyphsAndInks(doc:PdfDocument,id:ObjectId,caches:DocCaches):[Glyph[],Ink[]]{
  const out:Glyph[]=[],inks:Ink[]=[],content=doc.decodeContent(doc.getPageContent(id));if(!content)return[out,inks];
  const res=pageRes(doc,id);if(res){const pb=pageBox(doc,id);runContent(doc,res,content,new Mat(1,0,0,1,-pb.l,-pb.b),defaultTextState(),0,caches,out,inks);let n=0;for(const g of out)if(onPage(g,pb.w,pb.h))out[n++]=g;out.length=n;}return[out,inks];
}
type Point=readonly[number,number];
type PathPiece={kind:'line';points:readonly[Point,Point]}|{kind:'rect';points:readonly[Point,Point,Point,Point]}|{kind:'curve';points:readonly Point[]};
function translated(x:number,y:number):Mat{return new Mat(1,0,0,1,x,y);}
export function runContent(doc:PdfDocument,res:PdfDictionary,content:Content,baseCtm:Mat,init:TextState,depth:number,caches:DocCaches,out:Glyph[],inks:Ink[]):void{
  const fonts=fontsFromRes(doc,res,caches),xobjects=dictionary(doc,res.get('XObject'));
  const stack:{ctm:Mat;tc:number;tw:number;th:number;tl:number;trise:number;fsize:number;font:Font|null}[]=[],fillStack:boolean[]=[];
  let ctm=baseCtm,tm=Mat.ID,tlm=Mat.ID,font:Font|null=null,{fsize,tc,tw,th,tl,trise}=init,cur:Point=[0,0],start:Point=[0,0],fillLight=false;
  const path:PathPiece[]=[],same=(a:Point,b:Point):boolean=>a[0]===b[0]&&a[1]===b[1];
  for(const op of content.operations){const a=op.operands,f=(i:number):number=>number(a[i])??0,matrix=():Mat=>new Mat(f(0),f(1),f(2),f(3),f(4),f(5));
    switch(op.operator){
      case'q':stack.push({ctm,tc,tw,th,tl,trise,fsize,font});fillStack.push(fillLight);break;
      case'Q':{fillLight=fillStack.pop()??false;const saved=stack.pop();if(saved)({ctm,tc,tw,th,tl,trise,fsize,font}=saved);break;}
      case'cm':ctm=matrix().then(ctm);break;
      case'BT':tm=Mat.ID;tlm=Mat.ID;break;
      case'ET':break;
      case'Tf':if(a[0]?.kind==='name')font=fonts.get(nameText(a[0]))??null;fsize=f(1);break;
      case'Td':tlm=translated(f(0),f(1)).then(tlm);tm=tlm;break;
      case'TD':tl=-f(1);tlm=translated(f(0),f(1)).then(tlm);tm=tlm;break;
      case'Tm':tlm=matrix();tm=tlm;break;
      case'T*':tlm=translated(0,-tl).then(tlm);tm=tlm;break;
      case'Tc':tc=f(0);break;case'Tw':tw=f(0);break;case'Tz':th=f(0)/100;break;case'TL':tl=f(0);break;case'Ts':trise=f(0);break;
      case'Tj':case"'":case'"':{
        if(op.operator!== 'Tj'){tlm=translated(0,-tl).then(tlm);tm=tlm;}
        if(op.operator==='"'){tw=f(0);tc=f(1);}
        const last=a.at(-1);if(font&&last?.kind==='string')tm=showText(font,last.value,fsize,tc,tw,th,trise,tm,ctm,out);break;
      }
      case'TJ':if(font&&a[0]?.kind==='array')for(const el of a[0].value){if(el.kind==='string')tm=showText(font,el.value,fsize,tc,tw,th,trise,tm,ctm,out);else{const adj=number(el);if(adj!==null)tm=translated(-adj/1000*fsize*th,0).then(tm);}}break;
      case'm':cur=ctm.apply(f(0),f(1));start=cur;break;
      case'l':{const p=ctm.apply(f(0),f(1));path.push({kind:'line',points:[cur,p]});cur=p;break;}
      case'c':case'v':case'y':{const pts:Point[]=[];for(let k=0;k<Math.floor(a.length/2);k++)pts.push(ctm.apply(f(2*k),f(2*k+1)));if(pts.length){path.push({kind:'curve',points:[cur,...pts]});cur=pts.at(-1)!;}break;}
      case'h':if(!same(cur,start))path.push({kind:'line',points:[cur,start]});cur=start;break;
      case're':{const x=f(0),y=f(1),w=f(2),h=f(3);path.push({kind:'rect',points:[ctm.apply(x,y),ctm.apply(x+w,y),ctm.apply(x+w,y+h),ctm.apply(x,y+h)]});cur=ctm.apply(x,y);start=cur;break;}
      case'S':case's':case'f':case'F':case'f*':case'B':case'B*':case'b':case'b*':{
        if(['s','b','b*'].includes(op.operator)&&!same(cur,start))path.push({kind:'line',points:[cur,start]});
        paintPath(path,['S','s','B','B*','b','b*'].includes(op.operator),!['S','s'].includes(op.operator),fillLight,inks);path.length=0;break;
      }
      case'n':path.length=0;break;
      case'g':case'rg':case'k':case'sc':case'scn':{const values=a.map(number),v=values.every((n):n is number=>n!==null)?values:[];fillLight=v.length===1?v[0]!>=.9:v.length===3?Math.min(...v)>=.9:v.length===4?Math.max(...v)<=.1:false;break;}
      case'cs':fillLight=false;break;
      case'Do':{
        if(depth>=8||a[0]?.kind!=='name')break;const obj=xobjects?.get(nameText(a[0])),id=reference(obj),stream=deref(doc,obj);if(stream?.kind!=='stream'||nameText(stream.value.dict.get('Subtype'))!=='Form')break;
        let form=id?caches.forms.get(idKey(id)):undefined;if(!form){const data=doc.decompressStream(stream.value);if(!data)break;const decoded=doc.decodeContent(data);if(!decoded)break;form=decoded;if(id)caches.forms.set(idKey(id),form);}
        const rawMatrix=stream.value.dict.get('Matrix');let formMat=Mat.ID;if(rawMatrix?.kind==='array'&&rawMatrix.value.length===6){const v=rawMatrix.value.map(number).filter((x):x is number=>x!==null);if(v.length===6)formMat=new Mat(v[0]!,v[1]!,v[2]!,v[3]!,v[4]!,v[5]!);}
        const formRes=dictionary(doc,stream.value.dict.get('Resources'))??res;
        runContent(doc,formRes,form,formMat.then(ctm),{tc,tw,th,tl,trise,fsize},depth+1,caches,out,inks);break;
      }
      default:break;
    }
  }
}
export function paintPath(path:readonly PathPiece[],stroke:boolean,fill:boolean,fillLight:boolean,inks:Ink[]):void{
  const bbox=(pts:readonly Point[]):{l:number;b:number;r:number;t:number}=>{let l=Infinity,b=Infinity,r=-Infinity,t=-Infinity;for(const[x,y]of pts){l=Math.min(l,x);b=Math.min(b,y);r=Math.max(r,x);t=Math.max(t,y);}return{l,b,r,t};};
  const keep=(ink:Ink):void=>{if(worthKeeping(ink))inks.push(ink);};
  if(fill&&!fillLight){const bounds=bbox(path.flatMap(p=>Array.from(p.points)));if(Number.isFinite(bounds.l))keep({kind:'blot',...bounds});return;}if(!stroke)return;
  for(const piece of path){
    if(piece.kind==='line'){const[a,z]=piece.points;keep({kind:'seg',x0:a[0],y0:a[1],x1:z[0],y1:z[1]});}
    else if(piece.kind==='rect'){const c=piece.points,axis=(Math.abs(c[0][1]-c[1][1])<1e-6&&Math.abs(c[1][0]-c[2][0])<1e-6)||(Math.abs(c[0][0]-c[1][0])<1e-6&&Math.abs(c[1][1]-c[2][1])<1e-6);if(axis)keep({kind:'rect',...bbox(c)});else for(let k=0;k<4;k++){const a=c[k]!,z=c[(k+1)%4]!;keep({kind:'seg',x0:a[0],y0:a[1],x1:z[0],y1:z[1]});}}
    else keep({kind:'blot',...bbox(piece.points)});
  }
}
export function showText(font:Font,bytes:Uint8Array,fsize:number,tc:number,tw:number,th:number,trise:number,tm:Mat,ctm:Mat,out:Glyph[]):Mat{
  for(const code of codes(font.twoByte,bytes)){
    const[text,w]=font.decodeCode(code),w0=w/1000,trm=new Mat(fsize*th,0,0,fsize,0,trise).then(tm).then(ctm),desc=font.descent/1000,asc=font.ascent/1000;
    const[x0,y0]=trm.apply(0,desc),[x1,y1]=trm.apply(w0,desc),[x2,y2]=trm.apply(w0,asc),[x3,y3]=trm.apply(0,asc),upright=trm.a>0&&Math.abs(trm.b)<=1e-6*trm.a;
    const left=upright?Math.min(x0,x1):Math.min(x0,x1,x2,x3),bot=upright?Math.min(y0,y3):Math.min(y0,y1,y2,y3),right=upright?Math.max(x0,x1):Math.max(x0,x1,x2,x3),top=upright?Math.max(y0,y3):Math.max(y0,y1,y2,y3);
    const quad=upright?null:[x0,y0,x1,y1,x2,y2,x3,y3].map(Math.fround) as [number,number,number,number,number,number,number,number];
    if(text!==null)for(const ch of text)if(ch!=='\0')out.push({ch,l:Math.fround(left),b:Math.fround(bot),r:Math.fround(right),t:Math.fround(top),ll:Math.fround(left),lb:Math.fround(bot),lr:Math.fround(right),lt:Math.fround(top),font:font.hash,quad});
    tm=translated((w0*fsize+tc+(!font.twoByte&&code===32?tw:0))*th,0).then(tm);
  }return tm;
}
