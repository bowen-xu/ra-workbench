// Complete extract_page production algorithm of pdfium_backend.rs:804-1038.
import {PdfPage,RENDER_SCALE,type LinkAnnot} from './page.mts';
import {toDisplayFrame} from './glyph.mts';
import type {Page} from './native.mts';
import type {Doc} from '../dparse-render.mts';
import type {Renderer} from '../render.mts';
import type {PageGeom,PdfMeta} from '../pdf-meta.mts';
import type {PageParserCells} from '../textparse.mts';
import type {DeferredRender} from './deferred.mts';
import type {RgbImage} from '../../image-preprocessing.mts';
import {resizeImage} from '../../image-preprocessing.mts';
import {checkedRenderDims,fastDownscale,noRaster,rustBitmap} from './render.mts';
import {timed} from '../timing.mts';
import {PdfError} from '../error.mts';
export interface PageSources {page:Page|null;dparse:Doc|null;meta:PdfMeta|null;renderer:Renderer|null;defer:DeferredRender|null}
const roundEven=(v:number):number=>{const f=Math.floor(v),d=v-f;return d<.5?f:d>.5?f+1:f%2===0?f:f+1;};
const f32=Math.fround;
export function extractPage(sources:PageSources,geom:PageGeom,links:LinkAnnot[],index:number,rustCells:PageParserCells|null,renderImage:boolean):PdfPage{
  const {page,dparse,meta,renderer,defer}=sources,{width,height,rotation}=geom,[unrotW,unrotH]=geom.unrotated(),rc=rustCells??{prose:[],code:[],words:[],checkboxes:[]};
  const cells=rc.prose,codeCells=rc.code,wordCells=rc.words,checkboxes=rc.checkboxes;
  if(rotation!==0)for(const c of [...cells,...wordCells,...codeCells,...checkboxes])[c.l,c.t,c.r,c.b]=toDisplayFrame([c.l,c.t,c.r,c.b],rotation,unrotW,unrotH);
  const scanned=cells.length===0&&wordCells.length===0&&codeCells.length===0;
  let dpImage:RgbImage|null=null,dpLayout:RgbImage|null=null,pendingImage:Promise<RgbImage>|null=null;
  if(renderImage&&dparse){try{const layout=timed('dparse.render_layout',()=>dparse.render(index,1,1));if(!scanned)dpImage=timed('dparse.render',()=>dparse.render(index,RENDER_SCALE,1));dparse.releasePage(index);dpLayout=layout;}catch(error){throw new PdfError('Document',String(error),{cause:error});}}
  const scannedFallback=():RgbImage|null=>{if(!page&&dparse&&scanned){try{const full=timed('dparse.render',()=>dparse.render(index,RENDER_SCALE,1));dparse.releasePage(index);return full;}catch(error){throw new PdfError('Document',String(error),{cause:error});}}return null;};
  let image:RgbImage;
  if(dpImage)image=dpImage;
  else if(renderImage){
    const[tw,th]=checkedRenderDims(f32(f32(width*RENDER_SCALE)*1.5),f32(f32(height*RENDER_SCALE)*1.5),index+1),dw=Math.max(1,Math.round(f32(width*RENDER_SCALE))),dh=Math.max(1,Math.round(f32(height*RENDER_SCALE))),hint=cells.length===0?0:1;
    if(defer&&!scanned){pendingImage=defer.submit(index,tw,th,hint,dw,dh).wait();image={width:1,height:1,data:new Uint8Array(3)};}
    else{let big=rustBitmap(meta,renderer,page!==null,index,tw,th,hint);if(!big&&page)big=page.render(tw,th,'pdfium.render');const canvas=scannedFallback();if(big)image=timed('image.resize',()=>fastDownscale(big,dw,dh));else if(canvas)image=canvas;else throw noRaster(index);}
  }else image={width:1,height:1,data:new Uint8Array(3)};
  let imageLayout:RgbImage|null=null;
  if(dpLayout)imageLayout=dpLayout;
  else if(renderImage){const tw=Math.max(1,Math.ceil(f32(width*1.5))),th=Math.max(1,Math.ceil(f32(height*1.5)));let big=rustBitmap(meta,renderer,page!==null,index,tw,th,1);if(!big){if(!page)throw noRaster(index);big=page.render(tw,th,'pdfium.render_layout');}const dw=Math.max(1,roundEven(width)),dh=Math.max(1,roundEven(height));imageLayout=timed('image.resize_layout',()=>resizeImage(big!,dw,dh,'bicubic'));}
  if(rotation!==0)for(const link of links)[link.l,link.t,link.r,link.b]=toDisplayFrame([link.l,link.t,link.r,link.b],rotation,unrotW,unrotH);
  const result=PdfPage.fromCellsWithImage(width,height,RENDER_SCALE,cells,image);Object.assign(result,{codeCells,wordCells,checkboxes,imageLayout,pendingImage,links,rotation:0});if(rotation!==0&&scanned&&renderImage)result.unrotate(rotation);return result;
}
