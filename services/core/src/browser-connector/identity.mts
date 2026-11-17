// Original receiver identity seed and import read/write leases; no visible pairing secret.
import {mkdir,lstat,chmod,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AsyncRwLock} from '../storage/synchronization.mts';
export function newConnectionToken(){return randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');}
export class ReceiverIdentity{
 private readonly imports=new AsyncRwLock();
 private constructor(private readonly identity:string){}
 static async open(directory:string){try{await mkdir(directory,{recursive:true});}catch{throw new Error('无法创建浏览器连接配置');}let metadata;try{metadata=await lstat(directory);}catch{throw new Error('无法读取浏览器连接配置');}if(!metadata.isDirectory()||metadata.isSymbolicLink())throw new Error('浏览器连接配置目录不安全');if(process.platform!=='win32')try{await chmod(directory,0o700);}catch{throw new Error('无法保护浏览器连接配置');}const path=join(directory,'pairing-code');let seed:string;try{metadata=await lstat(path);if(!metadata.isFile()||metadata.isSymbolicLink()||metadata.size!==64)throw new Error('浏览器接收端身份文件不安全');if(process.platform!=='win32'&&(metadata.mode&0o077)!==0)throw new Error('浏览器接收端身份文件权限不安全');let file;try{file=await open(path,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));const buffer=Buffer.alloc(65);let offset=0;while(offset<buffer.length){const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,null);if(bytesRead===0)break;offset+=bytesRead;}seed=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,offset));}catch{throw new Error('无法读取浏览器接收端身份');}finally{await file?.close();}}catch(cause){if((cause as NodeJS.ErrnoException)?.code!=='ENOENT')throw cause instanceof Error&&cause.message.startsWith('浏览器')||cause instanceof Error&&cause.message==='无法读取浏览器接收端身份'?cause:new Error('无法读取浏览器接收端身份');seed=newConnectionToken();let file;try{file=await open(path,'wx',0o600);}catch{throw new Error('无法创建浏览器接收端身份');}try{const bytes=Buffer.from(seed);let offset=0;while(offset<bytes.length)offset+=(await file.write(bytes,offset,bytes.length-offset,null)).bytesWritten;await file.sync();}catch{throw new Error('无法保存浏览器接收端身份');}finally{await file.close();}if(process.platform!=='win32'){let handle;try{handle=await open(directory,'r');await handle.sync();}catch{throw new Error('浏览器接收端身份尚未可靠保存');}finally{await handle?.close();}}}if(!/^[0-9a-f]{64}$/u.test(seed))throw new Error('浏览器接收端身份格式损坏');return new ReceiverIdentity(createHash('sha256').update(seed).digest('hex'));}
 id(){return this.identity;}
 async withScope<T>(operation:(scope:string)=>T|Promise<T>):Promise<T|null>{let lease;try{lease=await this.imports.read();}catch{return null;}try{return await operation(this.identity);}finally{lease.release();}}
 async waitForImports(){let lease;try{lease=await this.imports.write();}catch{throw new Error('浏览器采集尚未完成，请重试退出');}lease.release();}
}
