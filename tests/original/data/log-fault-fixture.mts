/** Original log/tests/faults.rs real-delegate probes, with no fake engine. */
import type {ManagedFileSystem,ManagedHandle,ManagedWriter,SeekFrom} from '../../../packages/data-runtime/src/extent/file-system.mts';
import {NativeFileSystem,NativeHandle,NativeReader,NativeWriter} from '../../contracts/data-runtime-native-filesystem.mts';
import {ProbePanic} from './physical-types.mts';
export class Faults {
  private readonly values=new BigUint64Array(new SharedArrayBuffer(32));
  get mode():number{return Number(Atomics.load(this.values,0));}set mode(value:number){Atomics.store(this.values,0,BigInt(value));}
  get syncs():bigint{return Atomics.load(this.values,1);}get writes():bigint{return Atomics.load(this.values,2);}get bytes():bigint{return Atomics.load(this.values,3);}
  syncAttempt():void{Atomics.add(this.values,1,1n);}writeAttempt():void{Atomics.add(this.values,2,1n);}written(count:number):void{Atomics.add(this.values,3,BigInt(count));}
}
export class ProbeHandle implements ManagedHandle {
  constructor(readonly inner:NativeHandle,readonly state:Faults){}
  truncate(offset:bigint):Promise<void>{return this.inner.truncate(offset);}fileSize():Promise<bigint>{return this.inner.fileSize();}
  async sync():Promise<void>{this.state.syncAttempt();if(this.state.mode===3)throw new Error('synthetic sync error');if(this.state.mode===4)throw new ProbePanic('synthetic sync panic');await this.inner.sync();}
  close():Promise<void>{return this.inner.close();}
}
export class ProbeWriter implements ManagedWriter {
  constructor(readonly inner:NativeWriter,readonly state:Faults){}
  async write(bytes:Uint8Array):Promise<number>{this.state.writeAttempt();if(this.state.mode===1)throw new Error('synthetic write error');if(this.state.mode===2)throw new ProbePanic('synthetic write panic');const count=await this.inner.write(bytes);this.state.written(count);return count;}
  flush():Promise<void>{return this.inner.flush();}seek(offset:SeekFrom):Promise<bigint>{return this.inner.seek(offset);}
  truncate(offset:bigint):Promise<void>{return this.inner.truncate(offset);}allocate(offset:bigint,size:bigint):Promise<void>{return this.inner.allocate(offset,size);}
  close():Promise<void>{return this.inner.close();}
}
export class FileSystemProbe implements ManagedFileSystem<ProbeHandle,NativeReader,ProbeWriter> {
  readonly state=new Faults();private readonly inner=new NativeFileSystem();
  async create(path:string):Promise<ProbeHandle>{return new ProbeHandle(await this.inner.create(path),this.state);}
  async open(path:string,permission:'read'|'write'):Promise<ProbeHandle>{return new ProbeHandle(await this.inner.open(path,permission),this.state);}
  delete(path:string):Promise<void>{return this.inner.delete(path);}rename(from:string,to:string):Promise<void>{return this.inner.rename(from,to);}
  newReader(handle:ProbeHandle):Promise<NativeReader>{return this.inner.newReader(handle.inner);}
  async newWriter(handle:ProbeHandle):Promise<ProbeWriter>{return new ProbeWriter(await this.inner.newWriter(handle.inner),this.state);}
  deleteMetadata(path:string):Promise<void>{return this.inner.deleteMetadata(path);}existsMetadata(path:string):Promise<boolean>{return this.inner.existsMetadata(path);}
}
