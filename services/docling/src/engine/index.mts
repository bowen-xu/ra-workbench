// Original docling-pdf/lib.rs public one-shot and text-layer entry algorithms.
import {DoclingDocument} from './document.mts';
import {Pipeline} from './pipeline.mts';
import {ModelContext} from './model-context.mts';
import {resolveAsset} from './assets.mts';
import {EnrichmentOptions} from './pipeline/options.mts';
import type {OcrLang} from './ocr/types.mts';
import {PdfPage} from './pdfium-backend/page.mts';
import {PageTextParser,TextLayerTally} from './textparse.mts';
import {addOrphanRegions,assemblePage,stampPageNo,mergeContinuations} from './assembly.mts';
import type {Region} from './layout/types.mts';
import {PdfError} from './error.mts';
import {decodeImageLimited} from './image-input.mts';
export {Pipeline,Completion,ImageOutput,EnrichmentOptions,OcrLang,OcrMode,OcrEngine,HeadingHierarchyOptions} from './pipeline.mts';
export {pageCount,renderPages} from './pdfium-backend.mts';
export {modelInventory,modelPath,preferFp32,fp32Forced} from './model-paths.mts';
export {convertMetsGbs,convertMetsGbsWithOptions,convertMetsGbsWithPipeline} from './mets.mts';
export * as info from './info.mts';
export * as picture from './picture.mts';
export * as scanned from './scanned.mts';
export const UNREADABLE='not a readable PDF: the file is damaged or not a PDF (its structure could not be parsed)';
type Pages=readonly[number,number]|null;
export function convertTextLayer(bytes:Uint8Array,name:string):Promise<DoclingDocument>{return convertTextLayerPages(bytes,name,null);}
export async function convertTextLayerPages(bytes:Uint8Array,name:string,pages:Pages):Promise<DoclingDocument>{
  if(pages&&(pages[0]===0||pages[1]<pages[0]))throw new PdfError('Pdfium',`invalid page range ${pages[0]}-${pages[1]} (pages are 1-based, first <= last)`);
  const document=new DoclingDocument(name),parser=await PageTextParser.open(bytes);if(!parser)throw new PdfError('Document',UNREADABLE);
  try{const total=parser.pageCount(),tally=new TextLayerTally();
    for(let i=0;i<total;i++){
      const selected=pages===null||(i+1>=pages[0]&&i+1<=pages[1]);if(!selected&&tally.provesText(total))continue;
      const page=parser.textPage(i);tally.add(page);if(!selected)continue;
      const regions:Region[]=[];addOrphanRegions(regions,page.cells);const tables=regions.map(()=>null),enrichments=regions.map(()=>null),[nodes,links]=assemblePage(page,regions,tables,enrichments,null);stampPageNo(nodes,i+1);document.nodes.push(...nodes);document.links.push(...links);
    }
    if(tally.isVestigial())return new DoclingDocument(name);
    if(pages&&pages[0]>total)throw new PdfError('Pdfium',`page range ${pages[0]}-${pages[1]} is outside the document (${total} page(s))`);
    mergeContinuations(document.nodes);return document;
  }finally{parser.close();}
}
async function oneShot<Value>(use:(pipeline:Pipeline)=>Promise<Value>):Promise<Value>{const context=await ModelContext.open(resolveAsset('.models')),pipeline=await Pipeline.new(context);try{return await use(pipeline);}finally{await pipeline.close();}}
export function convert(bytes:Uint8Array,password:string|null,name:string):Promise<DoclingDocument>{return convertWithOptions(bytes,password,name,false,false,false,false,new EnrichmentOptions(),null,null);}
export function convertWithOptions(bytes:Uint8Array,password:string|null,name:string,noTableFormer:boolean,noOcr:boolean,forceFullPageOcr:boolean,noTextPanels:boolean,enrich:EnrichmentOptions,pages:Pages,language:OcrLang|null):Promise<DoclingDocument>{
  return oneShot(pipeline=>pipeline.noTableFormer(noTableFormer).noOcr(noOcr).forceFullPageOcr(forceFullPageOcr).noTextPanels(noTextPanels).enrichments(enrich).pages(pages).ocrLang(language).convert(bytes,password,name));
}
/** Exact original Pipeline::convert_image body; class hookup is a separate
 * centralized edit because the Pipeline source is frozen in its prior batch. */
export async function convertImageWithPipeline(pipeline:Pipeline,bytes:Uint8Array,name:string):Promise<DoclingDocument>{
  const image=await decodeImageLimited(bytes),page=PdfPage.fromCellsWithImage(Math.fround(image.width),Math.fround(image.height),1,[],image);
  page.imageLayout={width:image.width,height:image.height,data:image.data.slice()};return pipeline.processPages([page],name);
}
export function convertImage(bytes:Uint8Array,name:string):Promise<DoclingDocument>{return convertImageWithOptions(bytes,name,false,false,false,new EnrichmentOptions(),null);}
export function convertImageWithOptions(bytes:Uint8Array,name:string,noTableFormer:boolean,noOcr:boolean,noTextPanels:boolean,enrich:EnrichmentOptions,language:OcrLang|null):Promise<DoclingDocument>{
  return oneShot(pipeline=>convertImageWithPipeline(pipeline.noTableFormer(noTableFormer).noOcr(noOcr).noTextPanels(noTextPanels).enrichments(enrich).ocrLang(language),bytes,name));
}
export function convertPages(pages:PdfPage[],name:string):Promise<DoclingDocument>{return convertPagesWithOptions(pages,name,false,false,false,new EnrichmentOptions());}
export function convertPagesWithOptions(pages:PdfPage[],name:string,noTableFormer:boolean,noOcr:boolean,noTextPanels:boolean,enrich:EnrichmentOptions):Promise<DoclingDocument>{return oneShot(pipeline=>pipeline.noTableFormer(noTableFormer).noTextPanels(noTextPanels).noOcr(noOcr).enrichments(enrich).processPages(pages,name));}
export function convertPages(pages:PdfPage[],name:string):Promise<DoclingDocument>{return convertPagesWithOptions(pages,name,false,false,false,new EnrichmentOptions());}
export function convertPagesWithOptions(pages:PdfPage[],name:string,noTableFormer:boolean,noOcr:boolean,noTextPanels:boolean,enrich:EnrichmentOptions):Promise<DoclingDocument>{return oneShot(pipeline=>pipeline.noTableFormer(noTableFormer).noTextPanels(noTextPanels).noOcr(noOcr).enrichments(enrich).processPages(pages,name));}
