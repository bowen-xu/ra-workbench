// Original docling-pdf/src/picture.rs methods on the same Pipeline owner.
// Free method bodies preserve the original receiver; final class installation
// is a centralized integration item, not a second pipeline or model owner.
import type {RgbImage} from '../image-preprocessing.mts';
import type {PictureClass} from './document.mts';
import type {TextCell} from './pdfium-backend/page.mts';
import type {Pipeline} from './pipeline.mts';
import {PdfError} from './error.mts';
import {decodeImageLimited} from './image-input.mts';
import {pageOcrScale,ocrInput} from './pipeline/ocr-input.mts';
import {RAPIDOCR_MAX_SIDE} from './pipeline/options.mts';
export interface PictureText {text:string;provenance:'ppocr'|'tesseract'}
export function decodePicture(this:Pipeline,bytes:Uint8Array):Promise<RgbImage>{return decodeImageLimited(bytes);}
export async function classifyPicture(this:Pipeline,image:RgbImage):Promise<PictureClass[]|null>{
  return this.classifier.use(async model=>{if(!model)return null;try{return await model.classify(image);}catch(error){console.error(`docling-pdf: picture classifier: ${String(error)}`);return null;}});
}
export async function ocrPicture(this:Pipeline,image:RgbImage):Promise<PictureText|null>{
  const provenance=this.engine==='tesseract'?'tesseract':'ppocr',w=Math.fround(image.width),h=Math.fround(image.height);if(w<1||h<1)return null;
  const selected=this.pictureRenderScale!==null?pictureOcrScale(this.pictureRenderScale,w,h):pageOcrScale(this.ocrRenderScale,w,h,1),[view,scale]=ocrInput({image:null},image,1,selected),region={label:'text',score:1,l:0,t:0,r:w,b:h};
  const worker=await this.primary();let detected;try{const det=await worker.detModel();detected=det?await det.detect(view):null;}catch(error){throw new PdfError('Ocr',String(error),{cause:error});}
  const model=await worker.ocrModel();if(!model)return null;let cells;try{cells=await model.ocrPageWith(view,[region],scale,detected);}catch(error){throw new PdfError('Ocr',String(error),{cause:error});}
  const text=linesText(cells.map(([c])=>c));return text?{text,provenance}:null;
}
export function pictureOcrScale(p:number,w:number,h:number):number|null{const s=Math.min(p,Math.fround(RAPIDOCR_MAX_SIDE/Math.max(w,h)));return Math.abs(Math.fround(s-1))>Math.fround(1e-3)?s:null;}
export function linesText(input:TextCell[]):string{
  const cells=input.filter(c=>c.text.trim()).sort((a,b)=>a.t-b.t||a.l-b.l),rows:{t:number;b:number;cells:TextCell[]}[]=[];
  for(const c of cells){const mid=Math.fround(Math.fround(c.t+c.b)/2),last=rows.at(-1);if(last&&mid>=last.t&&mid<=last.b){last.t=Math.min(last.t,c.t);last.b=Math.max(last.b,c.b);last.cells.push(c);}else rows.push({t:c.t,b:c.b,cells:[c]});}
  return rows.map(row=>row.cells.sort((a,b)=>a.l-b.l).map(c=>c.text.trim()).join(' ')).join('\n');
}
