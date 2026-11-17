// Original content/error.rs; stable public category and original cause stay separate.
export type ContentErrorKind='Storage'|'Database'|'Io'|'Busy'|'Cancelled'|'BackfillBlocked'|'UnsafePath';
export class ContentError extends Error {
 constructor(readonly kind:ContentErrorKind,readonly original?:unknown){super(kind==='Storage'?String(original):kind==='Database'?`内容存储数据库操作失败：${String(original)}`:kind==='Io'?`内容存储文件操作失败：${String(original)}`:kind==='Busy'?'内容垃圾回收任务正在运行':kind==='Cancelled'?'内容垃圾回收已取消':kind==='BackfillBlocked'?`历史附件对账未完成，禁止删除内容对象：${String(original)}`:'内容对象路径不安全或与哈希不一致',original===undefined?undefined:{cause:original});this.name='ContentError';}
 diagnosticCode(){switch(this.kind){case'Busy':return'content_gc_busy';case'Cancelled':return'operation_cancelled';case'BackfillBlocked':return'content_gc_blocked';case'UnsafePath':return'content_integrity_error';case'Storage':case'Database':case'Io':return'storage_error';}}
}
export class ContentCommandError extends Error {
 readonly code:string;
 constructor(error:ContentError){super(error.message,{cause:error});this.name='ContentCommandError';this.code=error.diagnosticCode();}
 static from(error:ContentError){return new ContentCommandError(error);}
 static fromStorage(error:unknown){return new ContentCommandError(new ContentError('Storage',error));}
 toJSON(){return {code:this.code,message:this.message};}
}
