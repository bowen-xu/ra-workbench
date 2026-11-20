// Original scoped_text_files/atomic.rs: temporary bytes, fsync, rename/link, parent fsync, exact cleanup.
import {open,rename,link,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {TextFileError,textFileError} from '../scoped-text-files.mts';
export async function syncDirectory(directory:string){if(process.platform==='win32')return;const file=await open(directory,'r');try{await file.sync();}finally{await file.close().catch(()=>{});}}
async function writeTemporary(filename:string,bytes:Uint8Array){const file=await open(filename,'wx');try{await file.writeFile(bytes);await file.sync();}finally{await file.close().catch(()=>{});}}
export function atomicWrite(filename:string,bytes:Uint8Array){return atomicWriteWith(filename,bytes,writeTemporary);}
export async function atomicWriteWith(filename:string,bytes:Uint8Array,write:(filename:string,bytes:Uint8Array)=>Promise<void>){const parent=path.dirname(filename);if(parent===filename)throw new TextFileError('InvalidPath');const temporary=path.join(parent,`.writing-${randomUUID()}.tmp`);try{await write(temporary,bytes);await rename(temporary,filename);await syncDirectory(parent);}catch(cause){await unlink(temporary).catch(()=>{});throw textFileError(cause);}}
export async function atomicCreate(filename:string,bytes:Uint8Array){const parent=path.dirname(filename);if(parent===filename)throw new TextFileError('InvalidPath');const temporary=path.join(parent,`.writing-create-${randomUUID()}.tmp`);try{await writeTemporary(temporary,bytes);await link(temporary,filename);await unlink(temporary);await syncDirectory(parent);}catch(cause){await unlink(temporary).catch(()=>{});if(typeof cause==='object'&&cause!==null&&'code'in cause&&cause.code==='EEXIST')throw new TextFileError('FileConflict');throw textFileError(cause);}}
