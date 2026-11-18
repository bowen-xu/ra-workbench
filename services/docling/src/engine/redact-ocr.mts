// Complete original docling-pdf/src/redact_ocr.rs production methods (MIT).
import type {Pipeline} from './pipeline.mts';
import type {RgbImage} from '../image-preprocessing.mts';
import {PdfPage,type TextCell} from './pdfium-backend/page.mts';
import {PdfError} from './error.mts';
import {decodeImageLimited} from './image-input.mts';
import {encodeRgbPng} from './image-codec.mts';
import {pageOcrScale,ocrInput} from './pipeline/ocr-input.mts';
const PAD=2;
const u32=(n:number):number=>Number.isNaN(n)||n<=0?0:n>=0xffff_ffff?0xffff_ffff:Math.trunc(n);
export async function boxOut(this:Pipeline,bytes:Uint8Array,hasPii:(text:string)=>boolean):Promise<Uint8Array|null>{
  const image=await decodeImageLimited(bytes),w=image.width,h=image.height;if(w<2||h<2)return null;
  const cells=await ocrImageLines.call(this,image),hits=cells.filter(c=>hasPii(c.text));if(!hits.length)return null;
  for(const c of hits){const l=Math.max(0,u32(Math.max(0,c.l))-PAD),t=Math.max(0,u32(Math.max(0,c.t))-PAD),r=Math.min(Math.min(0xffff_ffff,u32(Math.max(0,c.r))+PAD),w),b=Math.min(Math.min(0xffff_ffff,u32(Math.max(0,c.b))+PAD),h);for(let y=t;y<b;y++)for(let x=l;x<r;x++)image.data.fill(0,(y*w+x)*3,(y*w+x)*3+3);}
  try{return encodeRgbPng(image);}catch(error){throw new PdfError('Pdfium',`box_out: png encode: ${String(error)}`,{cause:error});}
}
export async function ocrImageLines(this:Pipeline,image:RgbImage):Promise<TextCell[]>{
  const w=image.width,h=image.height,page=PdfPage.fromCellsWithImage(Math.fround(w),Math.fround(h),1,[],{width:w,height:h,data:image.data.slice()}),selected=pageOcrScale(this.ocrRenderScale,page.width,page.height,page.scale),[view,scale]=ocrInput({image:null},page.image,1,selected),region={label:'text',score:1,l:0,t:0,r:Math.fround(w),b:Math.fround(h)},worker=await this.primary();
  let detected;try{const det=await worker.detModel();detected=det?await det.detect(view):null;}catch(error){throw new PdfError('Ocr',String(error),{cause:error});}
  const model=await worker.ocrModel();if(!model)throw new PdfError('Ocr','OCR model unavailable');
  try{return(await model.ocrPageWith(view,[region],scale,detected)).map(([cell])=>cell);}catch(error){throw new PdfError('Ocr',String(error),{cause:error});}
}
