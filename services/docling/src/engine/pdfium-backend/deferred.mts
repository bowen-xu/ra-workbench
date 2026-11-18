// Original scoped DeferredRender job/reply loop, moved to an owned Node worker.
import {Worker} from 'node:worker_threads';
import {PdfError} from '../error.mts';
import type {RgbImage} from '../../image-preprocessing.mts';
interface Reply {id:number;image?:RgbImage;error?:{kind:'Pdfium'|'Document';message:string}}
interface Waiting {resolve:(image:RgbImage)=>void;reject:(error:unknown)=>void}
export class PendingImage {
  private available=true;
  constructor(private readonly result:Promise<RgbImage>){}
  wait():Promise<RgbImage>{if(!this.available)return Promise.reject(new PdfError('Pdfium','page bitmap resolved twice'));this.available=false;return this.result;}
}
export class DeferredRender {
  private readonly worker:Worker;private readonly waiting=new Map<number,Waiting>();private next=0;private ended=false;private readonly joined:Promise<void>;
  constructor(bytes:Uint8Array,password:string|null){
    const suffix=import.meta.url.endsWith('.mts')?'.mts':'.mjs';
    this.worker=new Worker(new URL(`./render-worker${suffix}`,import.meta.url),{workerData:{bytes,password}});
    this.worker.on('message',(reply:Reply)=>{const waiter=this.waiting.get(reply.id);if(!waiter)return;this.waiting.delete(reply.id);if(reply.image)waiter.resolve(reply.image);else waiter.reject(new PdfError(reply.error?.kind??'Pdfium',reply.error?.message??'page render thread ended early'));});
    this.joined=new Promise((resolve,reject)=>{this.worker.once('error',error=>{this.rejectAll(error);});this.worker.once('exit',()=>{this.rejectAll(new PdfError('Pdfium','page render thread ended early'));resolve();});});
  }
  private rejectAll(error:unknown):void{this.ended=true;for(const waiter of this.waiting.values())waiter.reject(error);this.waiting.clear();}
  submit(index:number,w:number,h:number,hint:number,dw:number,dh:number):PendingImage{
    const id=this.next++,result=new Promise<RgbImage>((resolve,reject)=>{if(this.ended){reject(new PdfError('Pdfium','page render thread ended early'));return;}this.waiting.set(id,{resolve,reject});this.worker.postMessage({kind:'render',id,index,w,h,hint,dw,dh});});
    // A page can be discarded by cancellation before resolveImage. The owner
    // retains the reply until the worker joins; observing this rejection here
    // does not replace the same result delivered to the surviving page.
    void result.catch(()=>undefined);return new PendingImage(result);
  }
  async close():Promise<void>{if(!this.ended)this.worker.postMessage({kind:'close'});await this.joined;}
}
