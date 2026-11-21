// Original raster/mod.rs Blend/put/draw placement, MIT.
import type{RgbImage}from'../../image-preprocessing.mts';
import type{Decoded}from'./image.mts';
import type{Rgb}from'./colour.mts';
import type{M}from'./geometry.mts';
import{FRect}from'./geometry.mts';
import{Rect,stretch,type Source}from'./stretch.mts';
type Blend={kind:'gray'|'rgb'}|{kind:'ramp';palette:readonly[Rgb,Rgb]}|{kind:'mask';fill:Rgb};
function put(canvas:RgbImage,x:number,y:number,pixel:Uint8Array,blend:Blend):void{
  if(x<0||y<0||x>=canvas.width||y>=canvas.height)return;const offset=(y*canvas.width+x)*3;
  if(blend.kind==='gray')canvas.data.set([pixel[0]!,pixel[0]!,pixel[0]!],offset);
  else if(blend.kind==='rgb')canvas.data.set(pixel.subarray(0,3),offset);
  else if(blend.kind==='ramp'){const[p0,p1]=blend.palette,value=pixel[0]!;for(let c=0;c<3;c++)canvas.data[offset+c]=(p0[c]!+Math.trunc((p1[c]!-p0[c]!)*value/255))&255;}
  else if(blend.kind==='mask'){const coverage=pixel[0]!;if(coverage===0)return;for(let c=0;c<3;c++)canvas.data[offset+c]=Math.trunc((canvas.data[offset+c]!*(255-coverage)+blend.fill[c]!*coverage)/255);}
}
export function draw(canvas:RgbImage,image:Decoded,matrix:M,clipping:Rect,fill:Rgb|null):void{
  const imageRect=FRect.fromPoints([matrix.apply(0,1),matrix.apply(0,0),matrix.apply(1,1),matrix.apply(1,0)]).outer();
  const clip=clipping.clone();clip.intersect(imageRect);if(clip.isEmpty())return;
  let source:Source,blend:Blend;const kind=image.kind;
  switch(kind.kind){
    case'bilevel':source={kind:'bilevel',data:kind.data,stride:kind.stride};blend=kind.palette===null?{kind:'gray'}:{kind:'ramp',palette:kind.palette};break;
    case'mask':if(fill===null)throw new Error('image mask fill colour');source={kind:'bilevel',data:kind.data,stride:kind.stride};blend={kind:'mask',fill};break;
    case'gray8':source={kind:'gray8',data:kind.data,stride:image.width};blend={kind:'gray'};break;
    case'rgb8':source={kind:'rgb8',data:kind.data,stride:image.width*3};blend={kind:'rgb'};break;
  }
  const bytes=BigInt(image.width)*BigInt(image.height)*BigInt(kind.kind==='bilevel'||kind.kind==='mask'?0:kind.kind==='gray8'?1:3);
  const options={bilinear:image.interpolate||bytes>60000000n,noSmoothing:false};
  const rotated=(Math.abs(matrix.b)>=0.5||matrix.a===0)||(Math.abs(matrix.c)>=0.5||matrix.d===0);
  if(rotated){
    if(!(Math.abs(matrix.a)<Math.abs(matrix.b)/20&&Math.abs(matrix.d)<Math.abs(matrix.c)/20&&Math.abs(matrix.a)<0.5&&Math.abs(matrix.d)<0.5))throw new Error('general affine image placement');
    const dw=imageRect.width(),dh=imageRect.height(),local=clip.clone();local.offset(-imageRect.left,-imageRect.top);
    const flipX=matrix.c>0,flipY=matrix.b<0,bitmap=local.swappedClipBox(dw,dh,flipX,flipY),result=stretch(source,image.width,image.height,dh,dw,bitmap,options);
    if(result===null)throw new Error('stretch');const cw=clip.width(),ch=clip.height();if(result.height!==cw||result.width!==ch)throw new Error('swapped clip size');
    for(let line=0;line<cw;line++){const x=clip.left+(flipX?cw-line-1:line);for(let i=0;i<ch;i++){const y=flipY?clip.top+ch-1-i:clip.top+i,offset=(line*result.width+i)*result.channels;put(canvas,x,y,result.data.subarray(offset,offset+result.channels),blend);}}return;
  }
  let dw=imageRect.width(),dh=imageRect.height();if(matrix.a<0)dw=-dw;if(matrix.d>0)dh=-dh;if(dw===0||dh===0)return;
  const bitmap=clip.clone();bitmap.offset(-imageRect.left,-imageRect.top);const result=stretch(source,image.width,image.height,dw,dh,bitmap,options);if(result===null)throw new Error('stretch');
  for(let row=0;row<result.height;row++)for(let col=0;col<result.width;col++){const offset=(row*result.width+col)*result.channels;put(canvas,clip.left+col,clip.top+row,result.data.subarray(offset,offset+result.channels),blend);}
}
