// Original docling-pdf/lib.rs standalone-image path, limits and orientation.
import type {RgbImage} from '../image-preprocessing.mts';
import {PdfError} from './error.mts';
import {unsigned} from './env.mts';
import {buildFeatures} from './platform/build-features.mts';
import {openImageReader} from './platform/image-reader.mts';
import type {ImageOrientation} from './platform/image-reader.mts';
import {openHeif} from './platform/heif.mts';
export function isHeif(bytes:Uint8Array):boolean{
  if(bytes.length<12||Buffer.from(bytes.subarray(4,8)).toString('ascii')!=='ftyp')return false;
  return['heic','heix','hevc','heim','heis','hevm','hevs','mif1','msf1'].includes(Buffer.from(bytes.subarray(8,12)).toString('ascii'));
}
export async function decodeHeif(bytes:Uint8Array,maxSide:number):Promise<RgbImage>{
  try{
    const context=await openHeif(bytes);try{
      const handle=await context.primaryImageHandle();if(handle.width>maxSide||handle.height>maxSide)throw new Error(`image dimensions ${handle.width}x${handle.height} exceed the ${maxSide}px per-side cap (DOCLING_RS_MAX_IMAGE_PIXELS overrides)`);
      const img=await context.decode(handle,{colourSpace:'rgb',chroma:'rgb'});try{const plane=img.interleaved;if(!plane)throw new Error('no RGB plane');const data=new Uint8Array(img.width*img.height*3);for(let y=0;y<img.height;y++)data.set(plane.data.subarray(y*plane.stride,y*plane.stride+img.width*3),y*img.width*3);return{width:img.width,height:img.height,data};}finally{await img.close();}
    }finally{await context.close();}
  }catch(error){throw new PdfError('Pdfium',`heif: ${error instanceof Error?error.message:String(error)}`,{cause:error});}
}
export async function decodeImageWithMaxSide(bytes:Uint8Array,maxSide:number):Promise<RgbImage>{
  if(isHeif(bytes)){if(buildFeatures.heif)return decodeHeif(bytes,maxSide);throw new PdfError('Pdfium','HEIC/HEIF input needs a build with the `heif` cargo feature (rebuild with --features heif; links the system libheif)');}
  try{
    const reader=await openImageReader(bytes,{guessFormat:true,maxImageWidth:maxSide,maxImageHeight:maxSide,maxAlloc:256*1024*1024});
    try{const decoder=await reader.intoDecoder();try{let orientation:ImageOrientation;try{orientation=await decoder.orientation();}catch{orientation='NoTransforms';}const image=await decoder.decode();try{await image.applyOrientation(orientation);return await image.intoRgb8();}finally{await image.close();}}finally{await decoder.close();}}finally{await reader.close();}
  }catch(error){throw new PdfError('Pdfium',`image: ${error instanceof Error?error.message:String(error)}`,{cause:error});}
}
export function decodeImageLimited(bytes:Uint8Array):Promise<RgbImage>{const cap=Number(unsigned(process.env.DOCLING_RS_MAX_IMAGE_PIXELS??'',0xffff_ffffn)??30_000n);return decodeImageWithMaxSide(bytes,cap);}
