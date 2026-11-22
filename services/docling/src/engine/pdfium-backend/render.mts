// Original raster/renderer dispatch and supersample downscale.
import {flag,unsigned} from '../env.mts';
import {PdfError} from '../error.mts';
import {timed} from '../timing.mts';
import {choice,Choice} from '../dparse-render.mts';
import {render as rasterRender} from '../raster.mts';
import type {Renderer} from '../render.mts';
import type {PdfMeta} from '../pdf-meta.mts';
import type {RgbImage} from '../../image-preprocessing.mts';
import {resizeCatmullRom} from '../resample.mts';
import {resizeCatmullRomSimd} from '../platform/fast-image-resize.mts';
let maxSide:number|undefined,slow:boolean|undefined;
export function checkedRenderDims(wPx:number,hPx:number,pageNo:number):[number,number]{
  maxSide??=Number(unsigned(process.env.DOCLING_RS_MAX_RENDER_PIXELS??'',0xffff_ffffn)??15000n);
  const w=Math.max(1,Math.round(wPx)),h=Math.max(1,Math.round(hPx));if(w>maxSide||h>maxSide)throw new PdfError('Pdfium',`page ${pageNo}: render size ${w.toFixed(0)}x${h.toFixed(0)} px exceeds the ${maxSide}px per-side cap (raise DOCLING_RS_MAX_RENDER_PIXELS); the page's declared size is implausibly large`);return[w,h];
}
export function noRaster(index:number):PdfError{return new PdfError('Document',`page ${index+1}: no page renderer — the file's object model could not be read (lopdf), the docling-parse renderer plugin is not installed (.docling-parse/lib) and the PDFium platform adapter is not available (configure PDFIUM_DYNAMIC_LIB_PATH or .pdfium/lib)`);}
export function rustBitmap(meta:PdfMeta|null,renderer:Renderer|null,pdfiumPage:boolean,index:number,width:number,height:number,bitmapHint:number):RgbImage|null{
  if(!meta)return null;const image=timed('raster.render',()=>rasterRender(meta,index,width,height));if(image)return image;
  if(pdfiumPage&&choice()===Choice.Pdfium)return null;if(!renderer)return null;return timed('render.page',()=>renderer.renderWithHint(index,width,height,bitmapHint));
}
export function fastDownscale(big:RgbImage,dw:number,dh:number):RgbImage{
  slow??=flag('DOCLING_RS_SLOW_RESIZE');if(!slow){try{const out=resizeCatmullRomSimd(big,dw,dh);if(out)return out;}catch{}}
  return resizeCatmullRom(big,dw,dh);
}
