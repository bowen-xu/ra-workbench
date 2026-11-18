// Original DeferredRender::serve: independent per-document render caches;
// orderly sender close drains queued jobs, replies, then joins the worker.
import {parentPort,workerData} from 'node:worker_threads';
import {PdfMeta} from '../pdf-meta.mts';
import {Renderer} from '../render.mts';
import {fastDownscale,noRaster,rustBitmap} from './render.mts';
import {timed} from '../timing.mts';
import {PdfError} from '../error.mts';
interface Job {kind:'render';id:number;index:number;w:number;h:number;hint:number;dw:number;dh:number}
const port=parentPort;if(!port)throw new Error('render worker requires its owned parent port');
const data=workerData as {bytes:Uint8Array;password:string|null},meta=await PdfMeta.openWithPassword(data.bytes,data.password);
if(!meta)throw noRaster(0);const renderer=new Renderer(meta);
let chain=Promise.resolve();
port.on('message',(job:Job|{kind:'close'})=>{
  chain=chain.then(()=>{
    if(job.kind==='close'){port.close();return;}
    try{const big=rustBitmap(meta,renderer,false,job.index,job.w,job.h,job.hint);if(!big)throw noRaster(job.index);const image=timed('image.resize',()=>fastDownscale(big,job.dw,job.dh));port.postMessage({id:job.id,image});}
    catch(error){port.postMessage({id:job.id,error:{kind:error instanceof PdfError?error.kind:'Pdfium',message:error instanceof Error?error.message:String(error)}});}
  });
});
