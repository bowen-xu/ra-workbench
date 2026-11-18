// Optional PDFium renderer branch of original pdfium_backend.rs:1283-1447.
// Only geometry, links and pixels are consumed; text remains textparse's.
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {init,type WrappedPdfiumModule} from '@embedpdf/pdfium';
import {PdfError} from '../error.mts';
import {PageGeom} from '../pdf-meta.mts';
import {timed,timedAsync} from '../timing.mts';
import type {RgbImage} from '../../image-preprocessing.mts';
import type {LinkAnnot} from './page.mts';
export class Lib {
  private constructor(private readonly api:WrappedPdfiumModule){}
  static async bind():Promise<Lib>{
    const wasm=await readFile(fileURLToPath(import.meta.resolve('@embedpdf/pdfium/pdfium.wasm'))),api=await init({wasmBinary:Uint8Array.from(wasm).buffer});api.PDFiumExt_Init();return new Lib(api);
  }
  open(bytes:Uint8Array,password:string|null):Session{return timed('pdfium.open',()=>new Session(this.api,bytes,password));}
  close():void{this.api.FPDF_DestroyLibrary();}
}
export class Session {
  private handle=0;private pointer=0;private closed=false;
  constructor(private readonly api:WrappedPdfiumModule,bytes:Uint8Array,password:string|null){
    try{this.pointer=api.pdfium.wasmExports.malloc(bytes.length);if(!this.pointer)throw new PdfError('Pdfium','PDF input allocation failed');api.pdfium.HEAPU8.set(bytes,this.pointer);this.handle=api.FPDF_LoadMemDocument(this.pointer,bytes.length,password??'');if(!this.handle)throw new PdfError('Pdfium',`PDFium error ${api.FPDF_GetLastError()}`);}catch(error){this.close();throw error;}
  }
  pageCount():number{return this.api.FPDF_GetPageCount(this.handle);}
  page(index:number):Page{const handle=this.api.FPDF_LoadPage(this.handle,index);if(!handle)throw new PdfError('Pdfium',`PDFium page ${index+1}: ${this.api.FPDF_GetLastError()}`);return new Page(this.api,this.handle,handle);}
  close():void{if(this.closed)return;this.closed=true;if(this.handle)this.api.FPDF_CloseDocument(this.handle);if(this.pointer)this.api.pdfium.wasmExports.free(this.pointer);this.handle=0;this.pointer=0;}
}
export class Page {
  private closed=false;
  constructor(private readonly api:WrappedPdfiumModule,private readonly document:number,private readonly handle:number){}
  size():[number,number]{return[Math.fround(this.api.FPDF_GetPageWidth(this.handle)),Math.fround(this.api.FPDF_GetPageHeight(this.handle))];}
  geom():PageGeom{const[w,h]=this.size();return new PageGeom(w,h,(this.api.FPDFPage_GetRotation(this.handle)&3)*90);}
  render(w:number,h:number,stage:string):RgbImage{
    return timed(stage,()=>{let bitmap=0;const api=this.api,pointer=api.pdfium.wasmExports.malloc(w*h*4);if(!pointer)throw new PdfError('Pdfium','page bitmap allocation failed');
      try{bitmap=api.FPDFBitmap_CreateEx(w,h,4,pointer,w*4);if(!bitmap)throw new PdfError('Pdfium',`bitmap creation: ${api.FPDF_GetLastError()}`);api.FPDFBitmap_FillRect(bitmap,0,0,w,h,0xffffffff);api.FPDF_RenderPageBitmap(bitmap,this.handle,0,0,w,h,0,0);
        const src=api.pdfium.HEAPU8.subarray(pointer,pointer+w*h*4),data=new Uint8Array(w*h*3);for(let i=0;i<w*h;i++){data[3*i]=src[4*i+2]!;data[3*i+1]=src[4*i+1]!;data[3*i+2]=src[4*i]!;}return{width:w,height:h,data};
      }finally{if(bitmap)api.FPDFBitmap_Destroy(bitmap);api.pdfium.wasmExports.free(pointer);}
    });
  }
  links(pageH:number):LinkAnnot[]{
    const api=this.api,m=api.pdfium,pointer=m.wasmExports.malloc(24),out:LinkAnnot[]=[];if(!pointer)throw new PdfError('Pdfium','link geometry allocation failed');
    try{m.HEAPU8.fill(0,pointer,pointer+24);while(api.FPDFLink_Enumerate(this.handle,pointer,pointer+4)){
      const view=()=>new DataView(m.HEAPU8.buffer),link=view().getUint32(pointer+4,true),action=api.FPDFLink_GetAction(link);if(!action)continue;
      const length=api.FPDFAction_GetURIPath(this.document,action,0,0);if(length<=0)continue;const uriPtr=m.wasmExports.malloc(length);if(!uriPtr)throw new PdfError('Pdfium','link URI allocation failed');let uri:string;
      try{api.FPDFAction_GetURIPath(this.document,action,uriPtr,length);const bytes=m.HEAPU8.subarray(uriPtr,uriPtr+length),end=bytes.indexOf(0);uri=new TextDecoder('utf-8',{ignoreBOM:true}).decode(end<0?bytes:bytes.subarray(0,end));}finally{m.wasmExports.free(uriPtr);}
      if(!['http://','https://','mailto:','tel:'].some(s=>uri.startsWith(s)))continue;
      if(api.FPDFLink_GetAnnotRect(link,pointer+8)){const v=view(),l=v.getFloat32(pointer+8,true),t=v.getFloat32(pointer+12,true),r=v.getFloat32(pointer+16,true),b=v.getFloat32(pointer+20,true);out.push({l,t:Math.fround(pageH-t),r,b:Math.fround(pageH-b),uri});}
    }return out;}finally{m.wasmExports.free(pointer);}
  }
  close():void{if(!this.closed){this.closed=true;this.api.FPDF_ClosePage(this.handle);}}
}
