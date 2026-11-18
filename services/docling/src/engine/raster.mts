// Original raster/mod.rs image-only page owner and fallback rules, MIT.
import type{RgbImage}from'../image-preprocessing.mts';
import type{PdfMeta}from'./pdf-meta.mts';
import{pageBox}from'./textparse.mts';
import{nameText,idKey}from'./pdf/object-model.mts';
import{nonempty,debugLog}from'./env.mts';
import{timed}from'./timing.mts';
import{M}from'./raster/geometry.mts';
import{Rect}from'./raster/stretch.mts';
import{asDict,resolveObject,integer,nameIs}from'./raster/objects.mts';
import{Walker,type Ctx}from'./raster/walker.mts';
import{decodeImage,type Decoded}from'./raster/image.mts';
import{draw}from'./raster/draw.mts';
export * as fax from'./raster/fax.mts';
export * as filters from'./raster/filters.mts';
export * as jpeg from'./jpeg.mts';
export * as stretch from'./raster/stretch.mts';
const f=Math.fround;
export function enabled():boolean{return!['pdfium','off','0'].includes(nonempty('DOCLING_RS_SCAN_RASTER')??'');}
export function render(meta:PdfMeta,index:number,width:number,height:number):RgbImage|null{
  try{return renderInner(meta,index,width,height);}catch(cause){debugLog(`docling-pdf: page ${index+1}: not rendered by the original raster (${String(cause)})`);return null;}
}
function renderInner(meta:PdfMeta,index:number,width:number,height:number):RgbImage{
  if(!enabled())throw new Error('DOCLING_RS_SCAN_RASTER=pdfium');
  if(width===0||height===0||width>32768||height>32768)throw new Error('bitmap size');
  const doc=meta.doc(),pageId=meta.pageId(index);if(pageId===null)throw new Error('page index');
  const page=asDict(doc,doc.getObject(pageId));if(page===null)throw new Error('page dict');
  const annots=resolveObject(doc,page.get('Annots'));
  if(annots?.kind==='array')for(const annotation of annots.value){const dict=asDict(doc,annotation);if(dict===null)continue;const flags=integer(doc,dict.get('F'));if(flags!==null&&(flags&2n)!==0n)continue;if(!nameIs(resolveObject(doc,dict.get('Subtype')),'Link'))throw new Error('annotation');}
  const box=pageBox(doc,pageId),geometry=meta.geometry(index);if(geometry===null)throw new Error('geometry');
  const l=box.l,b=box.b,r=f(l+box.w),t=f(b+box.h);
  const pageMatrix=geometry.rotation===90?new M(0,-1,1,0,-b,r):geometry.rotation===180?new M(-1,0,0,-1,r,t):geometry.rotation===270?new M(0,1,-1,0,t,-l):new M(1,0,0,1,-l,-b);
  const pw=geometry.width,ph=geometry.height;if(pw===0||ph===0)throw new Error('page size');
  const display=new M(f(f(width)/pw),f(0/pw),f(0/ph),f(-f(height)/ph),0,f(height)),device=new Rect(0,0,width,height);
  const[inline,resourceIds]=doc.getPageResources(pageId);let resources=inline;
  if(resources===null)for(const id of resourceIds){const object=doc.getObject(id);if(object?.kind==='dictionary'){resources=object.value;break;}}
  const ctx:Ctx={doc,obj2dev:pageMatrix.then(display),res:resources,pageRes:resources,device,depth:0};
  const walker=new Walker();walker.walk(ctx,doc.getPageContent(pageId),{ctm:M.ID,clip:device.clone(),textRender:0n,fill:[0,0,0],fillCs:'gray'});
  if(walker.draws.length===0)throw new Error('no image on the page');
  const canvas:RgbImage={width,height,data:new Uint8Array(width*height*3).fill(255)},cache=new Map<string,Decoded>();
  for(const placement of walker.draws){const key=idKey(placement.stream);let image=cache.get(key);if(image===undefined){const object=doc.getObject(placement.stream);if(object?.kind!=='stream')throw new Error('image stream');image=timed('raster.decode',()=>decodeImage(ctx,object.value,[width,height]));cache.set(key,image);}timed('raster.stretch',()=>draw(canvas,image!,placement.matrix,placement.clip,placement.fill));}
  return canvas;
}
