// Complete page-walk/render production owner from docling-pdf/pdfium_backend.rs.
// Default: original object/text model + raster/page renderer. PDFium is an
// optional explicit renderer or the original damaged-object-model fallback.
import {PdfMeta} from './pdf-meta.mts';
import {PageTextParser,type PageParserCells} from './textparse.mts';
import {Renderer} from './render.mts';
import {Doc,choice,Choice} from './dparse-render.mts';
import {Lib,type Session} from './pdfium-backend/native.mts';
import {DeferredRender} from './pdfium-backend/deferred.mts';
import {extractPage} from './pdfium-backend/extract.mts';
import {checkedRenderDims,noRaster,rustBitmap} from './pdfium-backend/render.mts';
import {PdfPage} from './pdfium-backend/page.mts';
import {PdfError} from './error.mts';
import {timed,timedAsync} from './timing.mts';
import {encodeRgbPng} from './image-codec.mts';
export {PdfPage,RENDER_SCALE,type TextCell,type LinkAnnot} from './pdfium-backend/page.mts';
export {type Glyph,glyphHeight,toDisplayFrame,codeCellsFromGlyphs} from './pdfium-backend/glyph.mts';
export {PendingImage} from './pdfium-backend/deferred.mts';
export interface RenderedPage {pageNo:number;width:number;height:number;png:Uint8Array}
export class PdfDocument {
  constructor(readonly pages:PdfPage[]){}
  static async open(bytes:Uint8Array,password:string|null):Promise<PdfDocument>{const pages:PdfPage[]=[];await forEachPage(bytes,password,true,true,null,(_i,_n,page)=>{pages.push(page);});return new PdfDocument(pages);}
}
let warned=false;
export async function bindOrSkip(metaOk:boolean):Promise<Lib|null>{
  if(metaOk&&choice()!==Choice.Pdfium)return null;
  try{return await Lib.bind();}catch(error){if(!metaOk)throw error;if(!warned){warned=true;console.error(`docling-pdf: DOCLING_RS_RENDERER=pdfium but the pdfium library could not be loaded (${String(error)}); falling back to the TypeScript renderer`);}return null;}
}
export async function pageCount(bytes:Uint8Array,password:string|null):Promise<number>{
  const meta=await timedAsync('meta.open',()=>PdfMeta.openWithPassword(bytes,password));if(meta)return meta.pageCount();
  const dp=Doc.openIfEnabled(bytes,password);if(dp){try{return dp.pageCount();}finally{dp.close();}}
  return timedAsync('pdfium.page_count',async()=>{const lib=await Lib.bind();let session:Session|null=null;try{session=lib.open(bytes,password);return session.pageCount();}finally{session?.close();lib.close();}});
}
export async function forEachPage(bytes:Uint8Array,password:string|null,renderImage:boolean,extractText:boolean,range:readonly[number,number]|null,f:(index:number,total:number,page:PdfPage)=>void|Promise<void>):Promise<void>{
  let meta=await timedAsync('meta.open',()=>PdfMeta.openWithPassword(bytes,password));
  const dparse=renderImage?Doc.openIfEnabled(bytes,password):null,lib=await bindOrSkip(meta!==null);let session:Session|null=null,defer:DeferredRender|null=null,parser:PageTextParser|null=null;
  try{
    session=lib?lib.open(bytes,password):null;parser=extractText?await timedAsync('textparse.open',()=>PageTextParser.openWithPassword(bytes,password)):null;
    const total=session?.pageCount()??meta?.pageCount()??0;if(meta&&session&&session.pageCount()!==meta.pageCount())meta=null;
    const renderer=meta&&renderImage?new Renderer(meta):null,[first,last]=range??[0,Math.max(0,total-1)];
    if(meta&&renderer&&!dparse&&!session)defer=new DeferredRender(bytes,password);
    for(let i=first;i<=last;i++){
      if(i>=total)break;const page=session?.page(i)??null;
      try{const geom=meta?.geometry(i)??page?.geom();if(!geom)throw noRaster(i);
        const links=meta?meta.links(i):page?page.links(geom.unrotated()[1]):[],rc=parser?timed('textparse',()=>parser!.cells(i)):null;
        const extracted=extractPage({page,dparse,meta,renderer,defer},geom,links,i,rc,renderImage);await f(i,total,extracted);
      }finally{page?.close();}
    }
  }finally{
    await defer?.close();session?.close();dparse?.close();lib?.close();
    // Original textparse.close is a detached allocator-only teardown. This
    // task releases the retained caches after delivery; no parsing is hidden.
    const retired=parser;setImmediate(()=>{timed('textparse.close',()=>retired?.close());});parser=null;
  }
}
export async function renderPages(bytes:Uint8Array,password:string|null,range:readonly[number,number]|null,scale:number):Promise<RenderedPage[]>{
  const dparse=Doc.openIfEnabled(bytes,password),meta=await PdfMeta.openWithPassword(bytes,password),lib=dparse?null:await bindOrSkip(meta!==null);let session:Session|null=null;
  try{
    session=lib?lib.open(bytes,password):null;const total=session?.pageCount()??dparse?.pageCount()??meta?.pageCount()??0;
    let first=0,last=Math.max(0,total-1);if(range){const[a,b]=range;if(a===0||b<a)throw new PdfError('Document',`invalid page range ${a}-${b} (pages are 1-based, first <= last)`);if(a>total)throw new PdfError('Document',`page range ${a}-${b} is outside the document (${total} page(s))`);first=a-1;last=Math.min(b,total)-1;}
    const renderer=!dparse&&meta?Renderer.withBitmapHint(meta,0):null,out:RenderedPage[]=[];
    for(let i=first;i<=last;i++){
      if(i>=total)break;let bitmap;
      if(dparse){try{bitmap=timed('dparse.rasterize',()=>dparse.render(i,scale,0));}catch(error){throw new PdfError('Document',String(error),{cause:error});}}
      else{let rust=null;const g=meta?.geometry(i);if(meta&&g){try{const[tw,th]=checkedRenderDims(Math.fround(g.width*scale),Math.fround(g.height*scale),i+1);rust=rustBitmap(meta,renderer,session!==null,i,tw,th,0);}catch{}}
        if(rust)bitmap=rust;else{if(!session)throw noRaster(i);const page=session.page(i);try{const[pw,ph]=page.size(),[tw,th]=checkedRenderDims(Math.fround(pw*scale),Math.fround(ph*scale),i+1);bitmap=page.render(tw,th,'pdfium.rasterize');}finally{page.close();}}
      }
      let png:Uint8Array;try{png=encodeRgbPng(bitmap);}catch(error){throw new PdfError('Document',`PNG-encoding page ${i+1}: ${String(error)}`,{cause:error});}out.push({pageNo:i+1,width:bitmap.width,height:bitmap.height,png});
    }return out;
  }finally{session?.close();dparse?.close();lib?.close();}
}
