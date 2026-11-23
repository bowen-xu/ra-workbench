// Original content/pdf_objects.rs; operations borrow the caller's existing SQL/content admission.
import {open,mkdir,copyFile,link,unlink,lstat,stat} from 'node:fs/promises';
import type {FileHandle} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {runCpuTask} from '@research-assistant/node-runtime/cpu-worker';
import type {Connection} from '../storage/connection.mts';
import {PHYSICAL_SQL} from '../physical-original-sql.mts';
import type {HashFileTaskInput, HashFileTaskOutput} from '../storage/hash-file-worker.mts';
export class PdfObjectError extends Error {
 constructor(readonly kind:'Io'|'Database'|'InvalidPdf'|'UnsafeStoredObject',readonly original?:unknown){super(kind==='InvalidPdf'?`invalid PDF source: ${String(original)}`:kind==='UnsafeStoredObject'?'unsafe stored PDF object':original instanceof Error?original.message:String(original),original===undefined?undefined:{cause:original});this.name='PdfObjectError';}
}
const TOKEN=Symbol('Core PDF object owner');
interface Source{readonly filename:string;readonly staged:FileHandle|null}
const sources=new WeakMap<PdfImportSource,Source>(),probes=new WeakMap<PdfProbe,{readonly source:PdfImportSource;readonly hash:string;readonly byteSize:bigint}>(),checkpoints=new WeakMap<PdfPublicationCheckpoint,{readonly hash:string;readonly preexisting:boolean}>();
function source(input:PdfImportSource){const value=sources.get(input);if(!value)throw new Error('PDF source was disposed');return value;}
function probe(input:PdfProbe){const value=probes.get(input);if(!value)throw new Error('PDF probe is not Core-owned');return value;}
export class PdfImportSource {
 constructor(token:symbol,value:Source){if(token!==TOKEN)throw new Error('Core PDF source constructor');sources.set(this,value);}
 async [Symbol.asyncDispose](){const value=sources.get(this);if(!value)return;sources.delete(this);if(value.staged){await value.staged.close().catch(()=>{});await unlink(value.filename).catch(()=>{});}}
}
export interface PdfSourceMetadata{readonly displayName:string;readonly sourcePath:string}
export class PdfProbe {
 constructor(token:symbol,input:PdfImportSource,hash:string,byteSize:bigint){if(token!==TOKEN)throw new Error('Core PDF probe constructor');probes.set(this,{source:input,hash,byteSize});}
 sha256(){return probe(this).hash;}
 sourceMetadata():PdfSourceMetadata{const filename=source(probe(this).source).filename;return {displayName:path.basename(filename)||'document.pdf',sourcePath:filename};}
}
export interface PublishedPdfObject{readonly sha256:string;readonly byteSize:bigint}
export class PdfPublicationCheckpoint {
 constructor(token:symbol,hash:string,preexisting:boolean){if(token!==TOKEN)throw new Error('Core PDF checkpoint constructor');checkpoints.set(this,{hash,preexisting});}
}
async function temporary(directory:string){const filename=path.join(directory,`.tmp${randomUUID()}`),file=await open(filename,'wx',0o600);return {filename,file};}
function pdfPath(directory:string,hash:string){return path.join(directory,hash.slice(0,2),hash.slice(2,4),hash+'.pdf');}
export async function hashFile(filename:string):Promise<readonly[string,bigint]>{try{const extension=import.meta.url.endsWith('.mts')?'.mts':'.mjs',result=await runCpuTask<HashFileTaskInput,HashFileTaskOutput>({module:new URL(`../storage/hash-file-worker${extension}`,import.meta.url),exportName:'hashFile',input:{filename}});return [result.sha256,BigInt(result.byteSize)];}catch(cause){throw cause instanceof PdfObjectError?cause:new PdfObjectError('Io',cause);}}
export class PdfObjectStore {
 private constructor(private readonly directory:string){}
 static forDirectory(directory:string){return new PdfObjectStore(directory);}
 inSnapshot(connection:Connection){return new PdfObjectsIn(TOKEN,this.directory,connection);}
 fileSource(filename:string){return new PdfImportSource(TOKEN,{filename,staged:null});}
 async stagePdfBytes(bytes:Uint8Array){let staged:Awaited<ReturnType<typeof temporary>>|undefined;try{staged=await temporary(this.directory);await staged.file.writeFile(bytes);return new PdfImportSource(TOKEN,{filename:staged.filename,staged:staged.file});}catch(cause){if(staged){await staged.file.close().catch(()=>{});await unlink(staged.filename).catch(()=>{});}throw new PdfObjectError('Io',cause);}}
 async checkpointPdfBytes(bytes:Uint8Array){const hash=createHash('sha256').update(bytes).digest('hex'),preexisting=await lstat(pdfPath(this.directory,hash)).then(()=>true,cause=>typeof cause==='object'&&cause!==null&&'code'in cause&&cause.code==='ENOENT'?false:true);return new PdfPublicationCheckpoint(TOKEN,hash,preexisting);}
}
export class PdfObjectsIn {
 constructor(token:symbol,private readonly directory:string,private readonly connection:Connection){if(token!==TOKEN)throw new Error('Core PDF snapshot constructor');}
 async probePdfSource(input:PdfImportSource){const filename=source(input).filename;try{const file=await open(filename,'r'),header=Buffer.alloc(5);try{let filled=0;while(filled<header.length){const {bytesRead}=await file.read(header,filled,header.length-filled,null);if(bytesRead===0){const cause=new Error('failed to fill whole buffer');Object.assign(cause,{code:'UNEXPECTED_EOF',kind:'UnexpectedEof'});throw cause;}filled+=bytesRead;}}finally{await file.close().catch(()=>{});}if(!header.equals(Buffer.from('%PDF-')))throw new PdfObjectError('InvalidPdf',filename);const [hash,size]=await hashFile(filename);return new PdfProbe(TOKEN,input,hash,size);}catch(cause){throw cause instanceof PdfObjectError?cause:new PdfObjectError('Io',cause);}}
 async publishPdf(proof:PdfProbe):Promise<PublishedPdfObject>{const value=probe(proof),relative=`${value.hash.slice(0,2)}/${value.hash.slice(2,4)}/${value.hash}.pdf`,destination=path.join(this.directory,relative);try{if(!await stat(destination).then(()=>true,()=>false)){const parent=path.dirname(destination);await mkdir(parent,{recursive:true});const staged=await temporary(parent);try{await copyFile(source(value.source).filename,staged.filename);await staged.file.sync();try{await link(staged.filename,destination);await unlink(staged.filename);}catch(cause){if(!(cause instanceof Error)||!('code'in cause)||cause.code!=='EEXIST')throw cause;}}finally{await staged.file.close().catch(()=>{});await unlink(staged.filename).catch(()=>{});}}if((await lstat(destination)).isSymbolicLink())throw new PdfObjectError('UnsafeStoredObject');const [hash,size]=await hashFile(destination);if(hash!==value.hash||size!==value.byteSize)throw new PdfObjectError('UnsafeStoredObject');}catch(cause){throw cause instanceof PdfObjectError?cause:new PdfObjectError('Io',cause);}try{await this.connection.run(PHYSICAL_SQL['content/pdf_objects.rs:publish_pdf'][0],value.hash,relative,value.byteSize);}catch(cause){throw new PdfObjectError('Database',cause);}return {sha256:value.hash,byteSize:value.byteSize};}
 async cleanupUnregisteredAfterError(checkpoint:PdfPublicationCheckpoint){const value=checkpoints.get(checkpoint);if(!value)throw new Error('PDF checkpoint is not Core-owned');if(value.preexisting)return;try{const row=await this.connection.get(PHYSICAL_SQL['content/pdf_objects.rs:cleanup_unregistered_after_error'][0],value.hash);if(!row||Number(Object.values(row)[0])!==0)return;const filename=pdfPath(this.directory,value.hash),metadata=await lstat(filename);if(!metadata.isFile())return;const [hash]=await hashFile(filename);if(hash===value.hash)await unlink(filename).catch(()=>{});}catch{ /* Original cleanup does not replace the preceding operation failure. */ }}
}
