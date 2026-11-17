// Original note_recovery_export.rs; no AppStore, SQLite, retry or application mutation.
import path from 'node:path';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {writeNewFile,ioErrorKind,rawOsError} from './export-file.mts';
export class RecoveryExportError extends Error {
 constructor(readonly code:'NOTE_RECOVERY_EXPORT_INVALID'|'NOTE_RECOVERY_EXPORT_IO'|'NOTE_RECOVERY_EXPORT_WORKER',message:string,readonly osError:number|null){super(message);this.name='RecoveryExportError';}
 toJSON(){return {code:this.code,message:this.message,osError:this.osError};}
}
export const RecoveryExportErrorSerde=defineSerde<{readonly code:string;readonly message:string;readonly osError:number|null}>({kind:'struct',denyUnknown:false,fields:{code:{shape:{kind:'string'}},message:{shape:{kind:'string'}},osError:{shape:{kind:'option',item:{kind:'i32'}}}}});
export async function writeRecovery(destination:string,content:string){if(!path.isAbsolute(destination)||Buffer.byteLength(content)>256*1024*1024)throw new RecoveryExportError('NOTE_RECOVERY_EXPORT_INVALID','导出路径必须为绝对路径，恢复文件不能超过 256 MiB；原数据未清理。',null);try{await writeNewFile(destination,Buffer.from(content));}catch(cause){if(typeof cause!=='object'||cause===null||!('code'in cause))throw cause;throw new RecoveryExportError('NOTE_RECOVERY_EXPORT_IO',`恢复文件写入失败（${ioErrorKind(cause)}）；原数据未清理。`,rawOsError(cause));}}
export async function exportNoteRecoveryFile(destination:string,content:string){try{await writeRecovery(destination,content);}catch(cause){if(cause instanceof RecoveryExportError)throw cause;throw new RecoveryExportError('NOTE_RECOVERY_EXPORT_WORKER','恢复导出工作线程未完成；原数据未清理。',null);}}
