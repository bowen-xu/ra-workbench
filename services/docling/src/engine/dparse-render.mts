// Complete production docling-pdf/src/dparse_render.rs renderer-shim ABI (MIT).
import {statSync,existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import koffi from 'koffi';
import {nonempty,debugLog} from './env.mts';
import {resolveAsset} from './assets.mts';
import type {RgbImage} from '../image-preprocessing.mts';
export enum Choice {Auto='auto',DoclingParse='docling-parse',Rust='rust',Pdfium='pdfium'}
export function choice():Choice {
  const value=nonempty('DOCLING_RS_RENDERER')??'auto';
  switch(value){case'auto':return Choice.Auto;case'docling-parse':return Choice.DoclingParse;case'rust':return Choice.Rust;case'pdfium':return Choice.Pdfium;default:console.error(`docling-pdf: unknown DOCLING_RS_RENDERER=${JSON.stringify(value)} (auto | docling-parse | rust | pdfium); using auto`);return Choice.Auto;}
}
export function requested():boolean{return choice()===Choice.DoclingParse;}
function platformLibName():string{return process.platform==='darwin'?'libdparse_render.dylib':process.platform==='win32'?'dparse_render.dll':'libdparse_render.so';}
function libPath():string{const p=nonempty('DOCLING_PARSE_RENDER_LIB')??resolveAsset('.docling-parse/lib');try{return statSync(p).isDirectory()?join(p,platformLibName()):p;}catch{return p;}}
function resourcesDir(lib:string):string|null{const env=nonempty('DOCLING_PARSE_RESOURCES');if(env)return env;const sibling=join(dirname(dirname(lib)),'pdf_resources');try{return statSync(sibling).isDirectory()?sibling:null;}catch{return null;}}
const ERR_LEN=1024;
const errorString=(bytes:Uint8Array):string=>{const end=bytes.indexOf(0);return new TextDecoder('utf-8',{ignoreBOM:true}).decode(end<0?bytes:bytes.subarray(0,end));};
function cstring(value:string|null):string|null{if(value?.includes('\0'))throw new Error('nul byte found in provided data');return value;}
export class Plugin {
  private constructor(readonly path:string,readonly library:ReturnType<typeof koffi.load>,readonly version:string,
    readonly open:(bytes:Uint8Array,length:number,password:string|null,error:Uint8Array,n:number)=>unknown,
    readonly pageCount:(handle:unknown)=>number,
    readonly render:(handle:unknown,page:number,scale:number,hint:number,rgba:unknown[],w:number[],h:number[],error:Uint8Array,n:number)=>number,
    readonly releasePage:(handle:unknown,page:number)=>void,readonly free:(pointer:unknown)=>void,readonly close:(handle:unknown)=>void){}
  static load():Plugin {
    const path=libPath(),library=koffi.load(path);
    try{
      const abi=library.func('int dpr_abi_version()'),got=abi();if(got!==2)throw new Error(`${path}: shim ABI ${got}, this build expects 2 — rebuild it with scripts/install/build_docling_parse_render.sh`);
      const version=library.func('const char *dpr_docling_parse_version()')() as string;
      const init=library.func('int dpr_init(const char *, _Out_ char *, int)'),error=new Uint8Array(ERR_LEN),resources=cstring(resourcesDir(path));
      if(init(resources,error,error.length)!==0)throw new Error(`dpr_init: ${errorString(error)}`);
      return new Plugin(path,library,version,
        library.func('void *dpr_open(const uint8_t *, size_t, const char *, _Out_ char *, int)'),
        library.func('int dpr_page_count(void *)'),
        library.func('int dpr_render(void *, int, double, double, _Out_ uint8_t **, _Out_ int *, _Out_ int *, _Out_ char *, int)'),
        library.func('void dpr_release_page(void *, int)'),library.func('void dpr_free(uint8_t *)'),library.func('void dpr_close(void *)'));
    }catch(error){library.unload();throw error;}
  }
}
let cached:Plugin|null|undefined;
export function plugin():Plugin|null{
  if(cached!==undefined)return cached;
  const selection=choice();if(selection!==Choice.DoclingParse)return cached=null;
  try{const loaded=Plugin.load();debugLog(`docling-pdf: rendering page images with docling-parse ${loaded.version} (${loaded.path})`);return cached=loaded;}
  catch(error){console.error(`docling-pdf: DOCLING_RS_RENDERER=docling-parse but the renderer plugin is unavailable (${String(error)}); falling back to the TypeScript renderer`);return cached=null;}
}
export function activeName():string{return plugin()?'docling-parse':choice()===Choice.Pdfium?'pdfium':'rust';}
export class Doc {
  private closed=false;
  private constructor(private readonly plugin:Plugin,private readonly handle:unknown){}
  static openIfEnabled(bytes:Uint8Array,password:string|null):Doc|null{const p=plugin();if(!p)return null;try{return Doc.open(p,bytes,password);}catch(error){console.error(`docling-pdf: docling-parse could not open the document (${String(error)}); falling back to the TypeScript renderer`);return null;}}
  private static open(p:Plugin,bytes:Uint8Array,password:string|null):Doc{const error=new Uint8Array(ERR_LEN),handle=p.open(bytes,bytes.length,cstring(password),error,error.length);if(handle===null)throw new Error(errorString(error));return new Doc(p,handle);}
  pageCount():number{return Math.max(0,this.plugin.pageCount(this.handle));}
  render(page:number,scale:number,bitmapHint:number):RgbImage{
    const rgba:unknown[]=[null],w=[0],h=[0],error=new Uint8Array(ERR_LEN),status=this.plugin.render(this.handle,page,scale,bitmapHint,rgba,w,h,error,error.length);
    if(status!==0||rgba[0]===null||w[0]!<=0||h[0]!<=0)throw new Error(errorString(error));
    try{const width=w[0]!,height=h[0]!,n=width*height,src=koffi.decode(rgba[0],'uint8_t',n*4) as number[],data=new Uint8Array(n*3);for(let i=0;i<n;i++)data.set(src.slice(4*i,4*i+3),3*i);return{width,height,data};}finally{this.plugin.free(rgba[0]);}
  }
  releasePage(page:number):void{this.plugin.releasePage(this.handle,page);}
  close():void{if(this.closed)return;this.closed=true;this.plugin.close(this.handle);}
}
