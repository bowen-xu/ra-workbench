// Complete production facade of docling-pdf/src/textparse.rs (MIT).
import { loadPdfDocument } from './pdf/object-parser.mts';
import { type PdfDocument,type ObjectId } from './pdf/object-model.mts';
import { glyphHeight,codeCellsFromGlyphs,type Glyph } from './pdfium-backend/glyph.mts';
import { PdfPage,type TextCell } from './pdfium-backend/page.mts';
import { lineCells,wordCells } from './dp-lines.mts';
import { find as findCheckboxes,type CheckBox } from './checkbox.mts';
import { weightClass } from './font-style.mts';
import type { GlyphStyle } from './heading-hierarchy.mts';
import { DocCaches,pageGlyphs,pageGlyphsCached,pageGlyphsAndInks,pageRes,fontsFromRes } from './textparse/content.mts';
import { pageSize,dropOverpaintedCells } from './textparse/geometry.mts';
import { loadDocument,openDocument,padShortXrefEntries } from './textparse/repairs.mts';
export { OpenError,loadDocument,openDocument,loadDocumentRaw,padShortXrefEntries,fixStreamLengths } from './textparse/repairs.mts';
export { PageBox,pageBox } from './textparse/geometry.mts';
export { parseToUnicode } from './textparse/cmap.mts';
export { glyphNameToChar } from './textparse/encodings.mts';
export interface PageParserCells {prose:TextCell[];words:TextCell[];code:TextCell[];checkboxes:CheckBox[];}
const emptyCells=():PageParserCells=>({prose:[],words:[],code:[],checkboxes:[]});
export async function contentDiagnosis(bytes:Uint8Array):Promise<string>{
  const doc=await loadDocument(bytes);if(!doc)return'document does not load';const caches=new DocCaches();let out='';
  for(const[n,id]of [...doc.getPages()].sort(([a],[b])=>a-b).slice(0,4)){const content=doc.getPageContent(id),ops=doc.decodeContent(content)?.operations.length??null,res=pageRes(doc,id),fonts=res?fontsFromRes(doc,res,caches).size:null,glyphs=pageGlyphsCached(doc,id,caches).length;
    out+=`\n   page ${n}: content ${content.length} B, ops ${ops??'UNDECODABLE'}, resources ${res?'ok':'MISSING'}, fonts ${fonts??'-'}, glyphs ${glyphs}`;
  }return out;
}
export class TextLayerTally {
  private pages=0;private lines=0;private chars=0;
  add(page:PdfPage):void{++this.pages;this.lines+=page.cells.length;this.chars+=page.cells.reduce((n,c)=>n+Array.from(c.text).length,0);}
  isVestigial():boolean{return this.lines===0||(this.lines<=this.pages&&this.chars<32);}
  provesText(totalPages:number):boolean{return this.lines>0&&(this.lines>totalPages||this.chars>=32);}
}
export function textLayerIsVestigial(pages:readonly PdfPage[]):boolean{const tally=new TextLayerTally();for(const p of pages)tally.add(p);return tally.isVestigial();}
export async function xrefRepairStatus(bytes:Uint8Array):Promise<string>{
  try{await loadPdfDocument(bytes,{password:null});return'loads unaided; no repair needed';}catch{}
  let fixed:Uint8Array;try{fixed=padShortXrefEntries(bytes);}catch(why){return`repair declined — ${String(why)}`;}
  try{await loadPdfDocument(fixed,{password:null});return'repaired: cross-reference entries padded to 20 bytes';}catch(error){return`padded the entries, but it still will not load: ${String(error)}`;}
}
export async function debugGlyphs(bytes:Uint8Array,index:number):Promise<[string,number,number,number,number][]> {
  const doc=await loadDocument(bytes);if(!doc)return[];const id=[...doc.getPages()].sort(([a],[b])=>a-b)[index]?.[1];return id?pageGlyphs(doc,id).map(g=>[g.ch,g.ll,g.lr,g.lb,g.lt]):[];
}
async function groupedPages(bytes:Uint8Array,group:(glyphs:readonly Glyph[],h:number,forceLtr:boolean)=>TextCell[]):Promise<[number,number,TextCell[]][]> {
  const doc=await loadDocument(bytes);if(!doc)return[];const caches=new DocCaches();return [...doc.getPages()].sort(([a],[b])=>a-b).map(([,id])=>{const[w,h]=pageSize(doc,id);return[w,h,group(pageGlyphsCached(doc,id,caches),h,true)];});
}
export function pdfTextlines(bytes:Uint8Array):Promise<[number,number,TextCell[]][]>{return groupedPages(bytes,lineCells);}
export function pdfWords(bytes:Uint8Array):Promise<[number,number,TextCell[]][]>{return groupedPages(bytes,wordCells);}
export class PageTextParser {
  private readonly caches=new DocCaches();
  private constructor(private readonly doc:PdfDocument,private readonly pages:ObjectId[]){}
  static open(bytes:Uint8Array):Promise<PageTextParser|null>{return this.openWithPassword(bytes,null);}
  static async openWithPassword(bytes:Uint8Array,password:string|null):Promise<PageTextParser|null>{try{const doc=await openDocument(bytes,password);return new PageTextParser(doc,[...doc.getPages()].sort(([a],[b])=>a-b).map(([,id])=>id));}catch{return null;}}
  pageCount():number{return this.pages.length;}
  close():void{this.caches.fonts.clear();this.caches.forms.clear();}
  glyphStyles(index:number):GlyphStyle[]{
    const id=this.pages[index];if(!id)return[];const[,h]=pageSize(this.doc,id),glyphs=pageGlyphsCached(this.doc,id,this.caches),styles=new Map([...this.caches.fonts.values()].map(f=>[f.hash,f.style]));
    return glyphs.filter(g=>!/^\p{White_Space}$/u.test(g.ch)&&Number.isFinite(g.ll)).map(g=>{const st=styles.get(g.font)??{weight:400,italic:false,known:false};return{l:g.ll,t:Math.fround(h-g.lt),r:g.lr,b:Math.fround(h-g.lb),height:glyphHeight(g),weightCls:weightClass(st.weight),italic:st.italic,styled:st.known};});
  }
  cells(index:number):PageParserCells{
    const id=this.pages[index];if(!id)return emptyCells();const[,h]=pageSize(this.doc,id),[glyphs,inks]=pageGlyphsAndInks(this.doc,id,this.caches);return{prose:lineCells(glyphs,h,true),words:wordCells(glyphs,h,true),code:codeCellsFromGlyphs(glyphs,h),checkboxes:findCheckboxes(inks,h)};
  }
  textPage(index:number):PdfPage{
    const id=this.pages[index];let w=612,h=792,glyphs:Glyph[]=[],inks:Parameters<typeof findCheckboxes>[0]=[];
    if(id){[w,h]=pageSize(this.doc,id);[glyphs,inks]=pageGlyphsAndInks(this.doc,id,this.caches);}
    const prose=lineCells(glyphs,h,true),words=wordCells(glyphs,h,true),code=codeCellsFromGlyphs(glyphs,h);dropOverpaintedCells(prose);dropOverpaintedCells(words);dropOverpaintedCells(code);
    const page=PdfPage.fromCells(w,h,1,prose);page.wordCells=words;page.codeCells=code;page.checkboxes=findCheckboxes(inks,h);return page;
  }
}
export async function pdfAllCells(bytes:Uint8Array):Promise<PageParserCells[]>{const parser=await PageTextParser.open(bytes);return parser?Array.from({length:parser.pageCount()},(_,i)=>parser.cells(i)):[];}
export async function pdfTextPages(bytes:Uint8Array):Promise<PdfPage[]>{const parser=await PageTextParser.open(bytes);return parser?Array.from({length:parser.pageCount()},(_,i)=>parser.textPage(i)):[];}
export async function glyphStyles(bytes:Uint8Array,pages:readonly number[]):Promise<Map<number,GlyphStyle[]>>{const out=new Map<number,GlyphStyle[]>(),parser=await PageTextParser.open(bytes);if(!parser)return out;for(const no of pages){if(no===0)continue;const styles=parser.glyphStyles(no-1);if(styles.length)out.set(no,styles);}return out;}
