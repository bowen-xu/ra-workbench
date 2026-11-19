// Original Core scoped_text_files/mod.rs, Workbench c54f796; constructor performs no I/O.
import path from 'node:path';
import {stat,lstat,rm} from 'node:fs/promises';
import * as legacy from './scoped-text-files/legacy.mts';
export type TextFileErrorKind='Io'|'InvalidManuscriptId'|'InvalidPath'|'FileNotFound'|'FileConflict'|'FileTooLarge'|'UnsupportedEncoding'|'SymlinkNotAllowed';
const MESSAGES={InvalidManuscriptId:'稿件标识无效',InvalidPath:'稿件路径无效',FileNotFound:'稿件文件不存在',FileConflict:'文件已在其他位置被修改，请重新载入后再保存',FileTooLarge:'文本文件超过 8 MiB 限制',UnsupportedEncoding:'第一版只支持 UTF-8 文本文件',SymlinkNotAllowed:'稿件工程不允许符号链接'};
export class TextFileError extends Error {
 constructor(readonly kind:TextFileErrorKind,cause?:unknown){super(kind==='Io'?(cause instanceof Error?cause.message:String(cause)):MESSAGES[kind],cause===undefined?undefined:{cause});this.name='TextFileError';}
 code(){switch(this.kind){case'Io':return'storage_error';case'InvalidManuscriptId':case'InvalidPath':return'invalid_input';case'FileNotFound':return'not_found';case'FileConflict':return'file_conflict';case'FileTooLarge':return'file_too_large';case'UnsupportedEncoding':return'unsupported_encoding';case'SymlinkNotAllowed':return'unsafe_path';}}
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
/** Same application-owned manuscript capability; no public root/path getter. */
export class ScopedTextFiles {
 constructor(private readonly directory:string,private readonly manuscriptId:string){}
 directories(){return legacy.listDirectories(this.directory,this.manuscriptId);}
 createDirectory(filename:string){return legacy.createDirectory(this.directory,this.manuscriptId,filename);}
 renameDirectory(from:string,to:string){return legacy.renameDirectory(this.directory,this.manuscriptId,from,to);}
 async stageDirectory(filename:string){return new StagedDirectory(STAGED_TOKEN,await legacy.stageDirectoryRemoval(this.directory,this.manuscriptId,filename));}
 restoreDirectory(filename:string,staged:StagedDirectory){return legacy.restoreStagedDirectory(this.directory,this.manuscriptId,filename,stagedPath(staged));}
 rename(from:string,to:string,touchDestination:boolean){return legacy.renameFile(this.directory,this.manuscriptId,from,to,touchDestination);}
 create(filename:string,content:string){return legacy.createTextFileWithContent(this.directory,this.manuscriptId,filename,content);}
 checkIdentity(){legacy.manuscriptSourceDirectory(this.directory,this.manuscriptId);}
 read(filename:string){return legacy.readTextFile(this.directory,this.manuscriptId,filename);}
 save(filename:string,content:string,expectedSha256:string|null){return legacy.saveTextFile(this.directory,this.manuscriptId,filename,content,expectedSha256);}
 delete(filename:string){return legacy.deleteFile(this.directory,this.manuscriptId,filename);}
 async stat(filename:string){try{const filename_=await legacy.resolveExistingFile(this.directory,this.manuscriptId,filename),metadata=await lstat(filename_,{bigint:true});const seconds=(ns:bigint)=>{const nanoseconds=(ns%1000000000n+1000000000n)%1000000000n;return [(ns-nanoseconds)/1000000000n,nanoseconds] as const;};const [mtime,mtimeNsec]=seconds(metadata.mtimeNs),[ctime,ctimeNsec]=seconds(metadata.ctimeNs);return {dev:metadata.dev,ino:metadata.ino,len:metadata.size,mtime,mtimeNsec,ctime,ctimeNsec};}catch(cause){throw textFileError(cause);}}
 async exists(filename:string){const root=legacy.manuscriptSourceDirectory(this.directory,this.manuscriptId);return stat(legacy.joinRaw(root,filename)).then(()=>true,()=>false);}
 async isFile(filename:string){const root=legacy.manuscriptSourceDirectory(this.directory,this.manuscriptId);return stat(legacy.joinRaw(root,filename)).then(value=>value.isFile(),()=>false);}
 async present(filename:string){const root=legacy.manuscriptSourceDirectory(this.directory,this.manuscriptId);try{await lstat(legacy.joinRaw(root,filename));return true;}catch(cause){if(typeof cause==='object'&&cause!==null&&'code' in cause&&cause.code==='ENOENT')return false;throw textFileError(cause);}}
}
