/** Physical POSIX binding for original doi/tests/fixture/gate.rs. No host reply
 * or Core action is supplied here. Kernel poll runs through Koffi's async call. */
import {constants,openSync,closeSync,readSync,writeSync} from 'node:fs';
import koffi,{type KoffiFunc} from 'koffi';
import type {AsyncFifo,FifoFile,FifoPlatform,Readiness} from './service-doi-original-gate.mts';

interface PollFd{fd:number;events:number;revents:number;}
function native(){
  if(process.platform!=='darwin'&&process.platform!=='linux')throw new Error('original_fifo_platform_unsupported');
  const library=koffi.load(process.platform==='darwin'?'/usr/lib/libSystem.B.dylib':'libc.so.6');
  const descriptor=koffi.struct({fd:'int',events:'short',revents:'short'});
  return{library,poll:library.func('poll','int',[koffi.inout(koffi.pointer(descriptor)),process.platform==='darwin'?'uint':'ulong','int']) as KoffiFunc<(descriptor:PollFd,count:number,timeout:number)=>number>};
}
export class FifoClosed extends Error{constructor(){super('original_fifo_closed');this.name='FifoClosed';}}
function wouldBlock(cause:unknown):boolean{return cause instanceof Error&&'code'in cause&&(cause.code==='EAGAIN'||cause.code==='EWOULDBLOCK');}

export class OriginalFifoFile implements FifoFile,AsyncFifo{
  private readonly native=native();
  private polling:Promise<number>|undefined;
  private closing=false;
  private closed=false;
  private closeTask:Promise<void>|undefined;
  constructor(readonly fd:number){}
  private available():void{if(this.closing||this.closed)throw new FifoClosed();}
  readExact(target:Uint8Array):void{
    this.available();let offset=0;
    while(offset<target.byteLength){const count=readSync(this.fd,target,offset,target.byteLength-offset,null);if(count===0)throw new Error('original_fifo_unexpected_eof');offset+=count;}
  }
  writeAll(bytes:Uint8Array):void{
    this.available();let offset=0;
    while(offset<bytes.byteLength){const count=writeSync(this.fd,bytes,offset,bytes.byteLength-offset,null);if(count===0)throw new Error('original_fifo_write_zero');offset+=count;}
  }
  private poll():Promise<number>{
    this.available();if(this.polling!==undefined)return this.polling;
    const descriptor:PollFd={fd:this.fd,events:1,revents:0};
    const physical=new Promise<number>((resolve,reject)=>this.native.poll.async(descriptor,1,100,(cause:unknown,result:number)=>{
      if(cause!==null){reject(cause);return;}
      if(!Number.isInteger(result)||result<0||result>1){reject(new Error('original_fifo_poll_failed'));return;}
      resolve(result===0?0:descriptor.revents);
    }));
    const pending=physical.finally(()=>{if(this.polling===pending)this.polling=undefined;});this.polling=pending;return pending;
  }
  async readable():Promise<Readiness>{
    for(;;){const flags=await this.poll();this.available();if(flags===0)continue;if(flags&(0x08|0x20))throw new Error('original_fifo_poll_descriptor_failed');
      if(flags&(0x01|0x10))return{tryIO:<T,>(action:(file:FifoFile)=>T)=>{this.available();try{return{kind:'complete',value:action(this)};}catch(cause){if(wouldBlock(cause))return{kind:'wouldBlock'};throw cause;}}};
    }
  }
  [Symbol.dispose]():void{if(this.closed)return;if(this.polling!==undefined||this.closing)throw new Error('original_fifo_wait_still_owned');this.closing=true;closeSync(this.fd);this.closed=true;}
  [Symbol.asyncDispose]():Promise<void>{return this.closeTask??=this.close();}
  private async close():Promise<void>{
    if(this.closed)return;this.closing=true;
    if(this.polling!==undefined)await Promise.allSettled([this.polling]);
    closeSync(this.fd);this.closed=true;
  }
}

export const fifo={
  mkfifo(filename:string,mode:number):void{const {library}=native();const result:number=library.func('int mkfifo(const char *path,unsigned int mode)')(filename,mode);if(result!==0)throw new Error('original_fifo_create_failed');},
  open(filename:string,options:{read:true;write:true;nonblocking:true}):OriginalFifoFile{
    if(options.read!==true||options.write!==true||options.nonblocking!==true)throw new TypeError('original_fifo_open_flags');
    const fd=openSync(filename,constants.O_RDWR|constants.O_NONBLOCK);
    try{return new OriginalFifoFile(fd);}catch(cause){try{closeSync(fd);}catch(cleanup){throw new AggregateError([cause,cleanup],'original_fifo_open_cleanup_failed');}throw cause;}
  },
  asyncFd(file:FifoFile):OriginalFifoFile{if(!(file instanceof OriginalFifoFile))throw new TypeError('foreign original FIFO');return file;},
} satisfies FifoPlatform;
