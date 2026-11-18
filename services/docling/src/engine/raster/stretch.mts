// Complete raster/stretch.rs production CStretchEngine, MIT.
const f = Math.fround, ONE = 65536;
export interface Options {bilinear: boolean; noSmoothing: boolean;}
export class Rect {
  constructor(public left=0,public top=0,public right=0,public bottom=0){}
  width():number{return this.right-this.left;} height():number{return this.bottom-this.top;}
  isEmpty():boolean{return this.left>=this.right||this.top>=this.bottom;}
  clone():Rect{return new Rect(this.left,this.top,this.right,this.bottom);}
  normalize():void{if(this.left>this.right)[this.left,this.right]=[this.right,this.left];if(this.top>this.bottom)[this.top,this.bottom]=[this.bottom,this.top];}
  intersect(other:Rect):void{const o=other.clone();o.normalize();this.normalize();this.left=Math.max(this.left,o.left);this.top=Math.max(this.top,o.top);this.right=Math.min(this.right,o.right);this.bottom=Math.min(this.bottom,o.bottom);if(this.left>this.right||this.top>this.bottom)this.left=this.top=this.right=this.bottom=0;}
  offset(dx:number,dy:number):void{this.left+=dx;this.right+=dx;this.top+=dy;this.bottom+=dy;}
  swappedClipBox(width:number,height:number,flipX:boolean,flipY:boolean):Rect{const r=new Rect(flipY?height-this.top:this.top,flipX?width-this.left:this.left,flipY?height-this.bottom:this.bottom,flipX?width-this.right:this.right);r.normalize();return r;}
}
export type Source={kind:'bilevel'|'gray8'|'rgb8';data:Uint8Array;stride:number};
export interface Stretched{width:number;height:number;channels:number;data:Uint8Array;}
interface PixelWeight{start:number;end:number;weights:Uint32Array;}
const round=(x:number):number=>Math.sign(x)*Math.floor(Math.abs(x)+0.5);
const fixed=(x:number):number=>{const value=round(x*ONE);let integer=Number.isNaN(value)?0n:value>=9223372036854775808?9223372036854775807n:value<=-9223372036854775808?-9223372036854775808n:BigInt(value);return Number(BigInt.asUintN(32,integer));};
const i32=(x:number):number=>Number.isNaN(x)?0:Math.max(-2147483648,Math.min(2147483647,Math.trunc(x)));
function calculateWeights(destLen:number,destMin:number,destMax:number,srcLen:number,srcMin:number,srcMax:number,options:Options):PixelWeight[]|null{
  if(destLen===0)return[];
  if(destMin>destMax)return null;
  const scale=srcLen/destLen,base=destLen>0?0:srcLen,table:PixelWeight[]=[];
  const weightCount=Math.ceil(Math.abs(scale))+1;
  if(options.noSmoothing||Math.abs(scale)<1){
    for(let pixel=destMin;pixel<destMax;pixel++){
      const pos=pixel*scale+scale/2+base,weights=new Uint32Array(Math.max(2,weightCount));let start:number,end:number;
      if(options.bilinear){start=Math.max(i32(Math.floor(pos-0.5)),srcMin);end=Math.min(i32(Math.floor(pos+0.5)),srcMax-1);if(start>=end)weights[0]=ONE;else{const second=fixed(pos-start-0.5);weights[0]=(ONE-second)>>>0;weights[1]=second;}}
      else{const index=i32(Math.floor(pos));start=Math.max(index,srcMin);end=Math.min(index,srcMax-1);weights[0]=ONE;}
      table.push({start,end,weights});
    }return table;
  }
  for(let pixel=destMin;pixel<destMax;pixel++){
    const sourceStart=pixel*scale+base,sourceEnd=sourceStart+scale;
    let start=Math.max(i32(Math.floor(Math.min(sourceStart,sourceEnd))),srcMin),end=Math.min(i32(Math.floor(Math.max(sourceStart,sourceEnd))),srcMax-1);
    if(start>end){start=Math.max(0,Math.min(Math.max(0,srcMax-1),start));table.push({start,end:start,weights:new Uint32Array(Math.max(1,weightCount))});continue;}
    const weights=new Uint32Array(Math.max(end-start+1,weightCount));let remaining=ONE,roundingError=0;
    for(let j=start;j<end;j++){
      let destStart=(j-base)/scale,destEnd=(j+1-base)/scale;if(destStart>destEnd)[destStart,destEnd]=[destEnd,destStart];
      const weight=Math.max(0,Math.min(destEnd,pixel+1)-Math.max(destStart,pixel)),converted=fixed(weight+roundingError);
      weights[j-start]=converted;remaining=(remaining-converted)>>>0;roundingError=weight-converted/ONE;
    }
    if(remaining!==0&&remaining<=ONE)weights[end-start]=remaining;
    else{if(end<=start)return null;end--;weights[end-start]=(weights[end-start]!+remaining)>>>0;}
    table.push({start,end,weights});
  }return table;
}
export function stretch(source:Source,sourceWidth:number,sourceHeight:number,destWidth:number,destHeight:number,clip:Rect,options:Options):Stretched|null{
  if(destWidth===0||destHeight===0||clip.isEmpty()||sourceWidth<=0||sourceHeight<=0)return null;
  const channels=source.kind==='rgb8'?3:1;
  const interpolate=!options.bilinear&&!options.noSmoothing&&destWidth!==0
    &&BigInt(Math.trunc(Math.abs(destHeight)/8))<BigInt(sourceWidth)*BigInt(sourceHeight)/BigInt(Math.abs(destWidth));
  const resample=options.noSmoothing?{bilinear:false,noSmoothing:true}:interpolate?{bilinear:true,noSmoothing:false}:options;
  const sx=f(f(sourceWidth)/f(destWidth)),sy=f(f(sourceHeight)/f(destHeight)),bx=destWidth>0?0:destWidth,by=destHeight>0?0:destHeight;
  const xs=[sx*(clip.left+bx),sx*(clip.right+bx)].sort((a,b)=>a-b),ys=[sy*(clip.top+by),sy*(clip.bottom+by)].sort((a,b)=>a-b);
  const srcClip=new Rect(i32(Math.floor(xs[0]!)),i32(Math.floor(ys[0]!)),i32(Math.ceil(xs[1]!)),i32(Math.ceil(ys[1]!)));srcClip.intersect(new Rect(0,0,sourceWidth,sourceHeight));if(srcClip.isEmpty())return null;
  const columns=clip.width(),rows=clip.height(),horizontal=calculateWeights(destWidth,clip.left,clip.right,sourceWidth,srcClip.left,srcClip.right,resample);if(horizontal===null)return null;
  const pitch=columns*channels,intermediate=new Uint8Array(pitch*srcClip.height());
  for(let r=srcClip.top;r<srcClip.bottom;r++){
    const length=source.kind==='bilevel'?source.stride:sourceWidth*channels,offset=r*source.stride;
    if(offset<0||offset+length>source.data.length)return null;
    const raw=source.data.subarray(offset,offset+length);let samples=raw;
    if(source.kind==='bilevel'){samples=new Uint8Array(source.stride*8);for(let b=0;b<raw.length;b++)for(let bit=0;bit<8;bit++)samples[b*8+bit]=((raw[b]!>>>(7-bit))&1)?255:0;}
    for(let col=0;col<horizontal.length;col++)for(let c=0;c<channels;c++){
      const weight=horizontal[col]!;let accumulator=0;
      for(let k=0;k<=weight.end-weight.start;k++){const value=samples[(weight.start+k)*channels+c];if(value===undefined)return null;accumulator=(accumulator+Math.imul(weight.weights[k]!,value))>>>0;}
      intermediate[(r-srcClip.top)*pitch+col*channels+c]=(accumulator>>>16)&255;
    }
  }
  const vertical=calculateWeights(destHeight,clip.top,clip.bottom,sourceHeight,srcClip.top,srcClip.bottom,resample);if(vertical===null)return null;
  const data=new Uint8Array(pitch*rows),accum=new Uint32Array(pitch);
  for(let y=0;y<vertical.length;y++){
    accum.fill(0);const weight=vertical[y]!;
    for(let k=0;k<=weight.end-weight.start;k++){
      const index=(weight.start+k-srcClip.top)*pitch;if(index<0||index+pitch>intermediate.length)return null;
      for(let i=0;i<pitch;i++)accum[i]=(accum[i]!+Math.imul(weight.weights[k]!,intermediate[index+i]!))>>>0;
    }
    for(let i=0;i<pitch;i++)data[y*pitch+i]=(accum[i]!>>>16)&255;
  }return{width:columns,height:rows,channels,data};
}
