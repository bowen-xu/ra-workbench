// Original raster/mod.rs image XObject decoding, MIT.
import type{PdfStream}from'../pdf/object-model.mts';
import type{Ctx}from'./walker.mts';
import{resolveObject,num,boolOrIntTrue,integer}from'./objects.mts';
import{colorSpace,palette,sample,type Rgb}from'./colour.mts';
import{filters,apply}from'./filters.mts';
import * as jpeg from'../jpeg.mts';
import * as fax from'./fax.mts';
const f=Math.fround;
export type Kind={kind:'bilevel';data:Uint8Array;stride:number;palette:readonly[Rgb,Rgb]|null}|{kind:'mask';data:Uint8Array;stride:number}|{kind:'gray8'|'rgb8';data:Uint8Array};
export interface Decoded{width:number;height:number;kind:Kind;interpolate:boolean;}
type Rows={kind:'packed';data:Uint8Array;bpc:number}|{kind:'fax';lines:(Uint8Array|null)[]}|{kind:'jpeg';image:jpeg.Image};
export function rgb8(data:Uint8Array,decode:readonly number[]|null,isDefault:boolean):Kind{
  if(isDefault)return{kind:'rgb8',data};const d=decode??[0,1,0,1,0,1],tables=Array.from({length:3},(_,c)=>{const min=d[2*c]??0,max=d[2*c+1]??1,step=f(f(max-min)/255);return Uint8Array.from({length:256},(_,v)=>Math.trunc(f(f(Math.min(1,Math.max(0,f(min+f(step*f(v))))))*255)));});
  for(let offset=0;offset+3<=data.length;offset+=3)for(let c=0;c<3;c++)data[offset+c]=tables[c]![data[offset+c]!]!;return{kind:'rgb8',data};
}
export function decodeImage(ctx:Ctx,stream:PdfStream,device:readonly[number,number]):Decoded{
  const doc=ctx.doc,d=stream.dict,int=(key:string):bigint|null=>integer(doc,d.get(key)),width=int('Width')??int('W'),height=int('Height')??int('H');
  if(width===null)throw new Error('Width');if(height===null)throw new Error('Height');if(width<=0n||height<=0n||width>65536n||height>65536n)throw new Error('image size');
  if(d.has('SMask')||d.has('Mask'))throw new Error('soft/colour-key mask');
  const w=Number(width),h=Number(height),mask=boolOrIntTrue(doc,d.get('ImageMask')??d.get('IM')),interpolate=boolOrIntTrue(doc,d.get('Interpolate')??d.get('I'));
  const rawDecode=resolveObject(doc,d.get('Decode')??d.get('D')),decode=rawDecode?.kind==='array'?rawDecode.value.flatMap(v=>{const n=num(resolveObject(doc,v));return n===null?[]:[n];}):null;
  const [data,codec]=apply(doc,stream.content,filters(doc,d));let rows:Rows;
  if(codec?.name==='DCTDecode'){
    if(mask)throw new Error('DCT image mask');
    // The pinned PDFium oracle uses full DCT size; preserve the original false
    // DCT_SCALING_LIKE_PDFIUM_TIP flag, rather than changing with host versions.
    const DCT_SCALING_LIKE_PDFIUM_TIP=false;let levels=0;
    if(DCT_SCALING_LIKE_PDFIUM_TIP&&device[0]>0&&device[1]>0){let ratio=width/BigInt(device[0]);const vertical=height/BigInt(device[1]);if(vertical<ratio)ratio=vertical;if(ratio<1n)ratio=1n;while(ratio>=2n&&levels<3){ratio>>=1n;levels++;}}
    const transform=(integer(doc,codec.parms?.get('ColorTransform'),1n)??1n)!==0n;
    const image=jpeg.decode(data,transform,1<<levels);if(image.width!==Math.ceil(w/(1<<levels))||image.height!==Math.ceil(h/(1<<levels)))throw new Error('JPEG size differs from the dictionary');rows={kind:'jpeg',image};
  }else if(codec?.name==='CCITTFaxDecode'){
    const p=codec.parms,pi=(key:string,fallback:bigint):bigint=>integer(doc,p?.get(key),fallback)??fallback,pb=(key:string):boolean=>boolOrIntTrue(doc,p?.get(key));
    let count=pi('Rows',0n);if(count>65535n)count=0n;
    const column=pi('Columns',1728n),params:fax.Params={k:Number(BigInt.asIntN(32,pi('K',0n))),endOfLine:pb('EndOfLine'),byteAlign:pb('EncodedByteAlign'),blackIs1:pb('BlackIs1'),columns:Number(column<0n?0n:column),rows:Number(count<0n?0n:count)};
    if(params.columns===0||params.columns>65535)throw new Error('CCITT columns');if(fax.pitch(params.columns)<Math.ceil(w/8))throw new Error('CCITT columns narrower than the image');rows={kind:'fax',lines:fax.decode(data,params,h)};
  }else if(codec!==null)throw new Error(`codec ${codec.name}`);
  else{const bpc=mask?1:Number(int('BitsPerComponent')??int('BPC')??0n);if(![1,2,4,8].includes(bpc))throw new Error(`${bpc} bits per component`);rows={kind:'packed',data,bpc};}
  const stride=Math.ceil(w/8);
  if(mask){
    const value=decode?.[0],defaultDecode=value===undefined||Math.trunc(value)===0,out=new Uint8Array(stride*h);
    if(rows.kind==='jpeg')throw new Error('DCT image mask');
    if(rows.kind==='packed'&&rows.data.length<stride*h)throw new Error('truncated image data');
    for(let y=0;y<h;y++){const row=rows.kind==='packed'?rows.data.subarray(y*stride,(y+1)*stride):rows.lines[y];if(row!=null)for(let x=0;x<stride;x++)out[y*stride+x]=defaultDecode?(~row[x]!)&255:row[x]!;}
    return{width:w,height:h,kind:{kind:'mask',data:out,stride},interpolate};
  }
  const object=d.get('ColorSpace')??d.get('CS');if(object===undefined)throw new Error('no ColorSpace');
  const cs=colorSpace(doc,object,ctx.res,ctx.pageRes),comps=cs.kind==='rgb'?3:1,defaultRgb=decode===null||decode.length===6&&decode.every((v,i)=>v===(i%2));
  const mapped=(bytes:Uint8Array,pal:Rgb[]):Uint8Array=>{const out=new Uint8Array(bytes.length*3);bytes.forEach((value,i)=>out.set(pal[value]!,i*3));return out;};
  let kind:Kind,outWidth=w,outHeight=h;
  if(rows.kind==='jpeg'){
    const image=rows.image;outWidth=image.width;outHeight=image.height;
    if(image.channels===1&&comps===1){const pal=palette(cs,8,decode);kind=pal===null?{kind:'gray8',data:image.data}:{kind:'rgb8',data:mapped(image.data,pal)};}
    else if(image.channels===3&&comps===3)kind=rgb8(image.data,decode,defaultRgb);else throw new Error('JPEG components vs colour space');
  }else if(rows.kind==='fax'){
    if(comps!==1)throw new Error('CCITT with an RGB colour space');const out=new Uint8Array(stride*h);for(let y=0;y<h;y++){const row=rows.lines[y];if(row!=null)out.set(row.subarray(0,stride),y*stride);}
    const pal=palette(cs,1,decode);kind={kind:'bilevel',data:out,stride,palette:pal===null?null:[pal[0]!,pal[1]!]};
  }else{
    const pitch=Math.ceil(w*rows.bpc*comps/8);if(rows.data.length<pitch*h)throw new Error('truncated image data');
    if(comps===3){if(rows.bpc!==8)throw new Error(`${rows.bpc}-bit RGB`);kind=rgb8(rows.data,decode,defaultRgb);}
    else if(rows.bpc===1){const pal=palette(cs,1,decode);kind={kind:'bilevel',data:rows.data,stride:pitch,palette:pal===null?null:[pal[0]!,pal[1]!]};}
    else{const pal=palette(cs,rows.bpc,decode);if(pal===null)kind={kind:'gray8',data:rows.data};else{const out=new Uint8Array(w*h*3);for(let y=0;y<h;y++){const row=rows.data.subarray(y*pitch,(y+1)*pitch);for(let x=0;x<w;x++)out.set(pal[sample(row,x,rows.bpc)]!,(y*w+x)*3);}kind={kind:'rgb8',data:out};}}
  }
  return{width:outWidth,height:outHeight,kind,interpolate};
}
