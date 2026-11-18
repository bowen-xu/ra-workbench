// Complete original docling-pdf/src/mets.rs production backend (MIT).
import type {DoclingDocument} from './document.mts';
import {PdfPage,type TextCell} from './pdfium-backend/page.mts';
import type {RgbImage} from '../image-preprocessing.mts';
import {Pipeline} from './pipeline.mts';
import {EnrichmentOptions} from './pipeline/options.mts';
import {PdfError} from './error.mts';
import {decodeImageLimited} from './image-input.mts';
import {convertPagesWithOptions} from './index.mts';
import {openGzipTar} from './platform/tar-reader.mts';
export function convertMetsGbs(bytes:Uint8Array,name:string):Promise<DoclingDocument>{return convertMetsGbsWithOptions(bytes,name,false,false,false,new EnrichmentOptions());}
export async function convertMetsGbsWithOptions(bytes:Uint8Array,name:string,noTableFormer:boolean,noOcr:boolean,noTextPanels:boolean,enrich:EnrichmentOptions):Promise<DoclingDocument>{return convertPagesWithOptions(await metsPages(bytes),name,noTableFormer,noOcr,noTextPanels,enrich);}
export async function convertMetsGbsWithPipeline(bytes:Uint8Array,name:string,pipeline:Pipeline):Promise<DoclingDocument>{return pipeline.processPages(await metsPages(bytes),name);}
export async function metsPages(bytes:Uint8Array):Promise<PdfPage[]>{
  const html=new Map<string,string>(),tiff=new Map<string,Uint8Array>();
  try{for await(const entry of openGzipTar(bytes)){
    const path=await entry.path(),base=path.split('/').at(-1)??path;
    if(base.endsWith('.html')||base.endsWith('.hocr')){const stem=base.slice(0,-5);try{html.set(stem,new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await entry.readAll()));}catch{}}
    else if(base.endsWith('.tif')||base.endsWith('.tiff')){const stem=base.slice(0,base.endsWith('.tif')?-4:-5);try{tiff.set(stem,await entry.readAll());}catch{}}
  }}catch(error){throw new PdfError('Pdfium',`mets tar: ${String(error)}`,{cause:error});}
  const pages:PdfPage[]=[];
  for(const[stem,hocr]of [...html].sort(([a],[b])=>a<b?-1:a>b?1:0)){const imageBytes=tiff.get(stem);if(!imageBytes)continue;let image:RgbImage;try{image=await decodeImageLimited(imageBytes);}catch(error){throw new PdfError('Pdfium',`mets image ${stem}: ${String(error)}`,{cause:error});}
    const[width,height,cells]=parseHocr(hocr,image);pages.push(PdfPage.fromCellsWithImage(width,height,1,cells,image));
  }
  if(!pages.length)throw new PdfError('Pdfium','mets: no hOCR/TIFF page pairs found in archive');return pages;
}
export function parseHocr(hocr:string,image:RgbImage):[number,number,TextCell[]]{
  const page=/ocr_page[^>]*?bbox\s+\d+\s+\d+\s+(\d+)\s+(\d+)/u.exec(hocr),width=Math.fround(page?Number(page[1]):image.width),height=Math.fround(page?Number(page[2]):image.height),cells:TextCell[]=[];
  for(const c of hocr.matchAll(/ocrx_word[^>]*?bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)[^>]*>([^<]*)<\//gu)){const text=unescape(c[5]!);if(!text.trim())continue;cells.push({text,l:Math.fround(Number(c[1])),t:Math.fround(Number(c[2])),r:Math.fround(Number(c[3])),b:Math.fround(Number(c[4]))});}
  return[width,height,cells];
}
function unescape(text:string):string{return text.replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&#39;',"'");}
