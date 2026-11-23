/** Test-only source adapter contracts for the retired raw engine/VFS boundary.
 * `physical-bindings-node.mts` supplies the TypeScript owners; this file keeps
 * the original finite contract independent from either owner implementation. */
import type {LogConfig} from '../../../packages/data-runtime/src/config.mts';
import type {LogEntry,LogHead,Maintenance} from '../../../packages/data-runtime/src/contracts.mts';
import type {LogEnvelope} from '../../../packages/data-runtime/src/envelope.mts';
import type {LogIoCounters} from '../../../packages/data-runtime/src/io-counters.mts';
import type {ManagedFileSystem,ManagedHandle,ManagedReader,ManagedWriter} from '../../../packages/data-runtime/src/extent/file-system.mts';
export interface OriginalPhysicalLog extends AsyncDisposable {
  append(position:bigint,payload:Uint8Array,sync:boolean):Promise<void>;
  head():Promise<LogHead>;readRange(first:bigint,count:number,bytes:number):Promise<readonly LogEntry[]>;
  sync():Promise<bigint>;compactPrefix(position:bigint,sync:boolean):Promise<void>;
  purge():Promise<Maintenance>;ioCounters():LogIoCounters;close():Promise<void>;
}
export interface OriginalPhysicalBindings {
  open(path:string,epoch:string|null):Promise<OriginalPhysicalLog>;
  openWithIo(config:LogConfig,epoch:string|null,io:LogIoCounters):Promise<OriginalPhysicalLog>;
  openWithFileSystem<H extends ManagedHandle,R extends ManagedReader,W extends ManagedWriter>(config:LogConfig,epoch:string|null,fs:ManagedFileSystem<H,R,W>):Promise<OriginalPhysicalLog>;
  readEnvelope(log:OriginalPhysicalLog,group:bigint,position:bigint):Promise<LogEnvelope>;
  encodeOriginalProtobuf(envelope:LogEnvelope):Promise<Uint8Array>;
  decodeOriginalProtobuf(bytes:Uint8Array):Promise<LogEnvelope>;
  writeEnvelope(log:OriginalPhysicalLog,group:bigint,envelope:LogEnvelope,sync:boolean):Promise<void>;
}
/** This is the original test panic injection, distinct from its recoverable I/O errors. */
export class ProbePanic extends Error {}
