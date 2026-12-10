// Original Core scoped_text_files/mod.rs, Workbench c54f796; constructor performs no I/O.
import path from 'node:path';
import {stat,lstat,rm} from 'node:fs/promises';
import * as legacy from './scoped-text-files/legacy.mts';
export type TextFileErrorKind='Io'|'InvalidScopeId'|'InvalidPath'|'FileNotFound'|'FileConflict'|'FileTooLarge'|'UnsupportedEncoding'|'SymlinkNotAllowed';
const MESSAGES={InvalidScopeId:'范围标识无效',InvalidPath:'文件路径无效',FileNotFound:'文件不存在',FileConflict:'文件已在其他位置被修改，请重新载入后再保存',FileTooLarge:'文本文件超过 8 MiB 限制',UnsupportedEncoding:'第一版只支持 UTF-8 文本文件',SymlinkNotAllowed:'工作区不允许符号链接'};
export class TextFileError extends Error {
 constructor(readonly kind:TextFileErrorKind,cause?:unknown){super(kind==='Io'?(cause instanceof Error?cause.message:String(cause)):MESSAGES[kind],cause===undefined?undefined:{cause});this.name='TextFileError';}
 code(){switch(this.kind){case'Io':return'storage_error';case'InvalidScopeId':case'InvalidPath':return'invalid_input';case'FileNotFound':return'not_found';case'FileConflict':return'file_conflict';case'FileTooLarge':return'file_too_large';case'UnsupportedEncoding':return'unsupported_encoding';case'SymlinkNotAllowed':return'unsafe_path';}}
}
export function textFileError(cause:unknown):TextFileError{return cause instanceof TextFileError?cause:new TextFileError('Io',cause);}
const STAGED_TOKEN=Symbol('owned staged directory');
const stagedPaths=new WeakMap<StagedDirectory,string>();
function stagedPath(value:StagedDirectory){const filename=stagedPaths.get(value);if(filename===undefined)throw new Error('staged directory was consumed');return filename;}
export class StagedDirectory {
 constructor(token:typeof STAGED_TOKEN,filename:string){if(token!==STAGED_TOKEN)throw new TextFileError('InvalidPath');stagedPaths.set(this,filename);}
 identity(){return path.basename(stagedPath(this));}
 async discard(){const filename=stagedPath(this);stagedPaths.delete(this);try{await rm(filename,{recursive:true});}catch(cause){throw textFileError(cause);}}
}
/** Same application-owned workspace file capability; no public root/path getter. */
export class ScopedTextFiles {
 constructor(private readonly directory:string,private readonly scopeId:string){}
 directories(){return legacy.listDirectories(this.directory,this.scopeId);}
 createDirectory(filename:string){return legacy.createDirectory(this.directory,this.scopeId,filename);}
 renameDirectory(from:string,to:string){return legacy.renameDirectory(this.directory,this.scopeId,from,to);}
 async stageDirectory(filename:string){return new StagedDirectory(STAGED_TOKEN,await legacy.stageDirectoryRemoval(this.directory,this.scopeId,filename));}
 restoreDirectory(filename:string,staged:StagedDirectory){return legacy.restoreStagedDirectory(this.directory,this.scopeId,filename,stagedPath(staged));}
 rename(from:string,to:string,touchDestination:boolean){return legacy.renameFile(this.directory,this.scopeId,from,to,touchDestination);}
 create(filename:string,content:string){return legacy.createTextFileWithContent(this.directory,this.scopeId,filename,content);}
 checkIdentity(){legacy.scopedSourceDirectory(this.directory,this.scopeId);}
 read(filename:string){return legacy.readTextFile(this.directory,this.scopeId,filename);}
 save(filename:string,content:string,expectedSha256:string|null){return legacy.saveTextFile(this.directory,this.scopeId,filename,content,expectedSha256);}
 delete(filename:string){return legacy.deleteFile(this.directory,this.scopeId,filename);}
 async stat(filename:string){try{const filename_=await legacy.resolveExistingFile(this.directory,this.scopeId,filename),metadata=await lstat(filename_,{bigint:true});const seconds=(ns:bigint)=>{const nanoseconds=(ns%1000000000n+1000000000n)%1000000000n;return [(ns-nanoseconds)/1000000000n,nanoseconds] as const;};const [mtime,mtimeNsec]=seconds(metadata.mtimeNs),[ctime,ctimeNsec]=seconds(metadata.ctimeNs);return {dev:metadata.dev,ino:metadata.ino,len:metadata.size,mtime,mtimeNsec,ctime,ctimeNsec};}catch(cause){throw textFileError(cause);}}
 async exists(filename:string){const root=legacy.scopedSourceDirectory(this.directory,this.scopeId);return stat(legacy.joinRaw(root,filename)).then(()=>true,()=>false);}
 async isFile(filename:string){const root=legacy.scopedSourceDirectory(this.directory,this.scopeId);return stat(legacy.joinRaw(root,filename)).then(value=>value.isFile(),()=>false);}
 async present(filename:string){const root=legacy.scopedSourceDirectory(this.directory,this.scopeId);try{await lstat(legacy.joinRaw(root,filename));return true;}catch(cause){if(typeof cause==='object'&&cause!==null&&'code' in cause&&cause.code==='ENOENT')return false;throw textFileError(cause);}}
}
