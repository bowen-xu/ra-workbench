// Isolated capability probe; this is not the selected Core connection adapter.
import koffi from 'koffi';
import {parentPort,workerData} from 'node:worker_threads';
function requireParentPort(){if(parentPort===null)throw new Error('SQLITE_PROBE_PARENT_REQUIRED');return parentPort;}
const port=requireParentPort();
const input:unknown=workerData;
if(input===null||typeof input!=='object'||!('filename'in input)||typeof input.filename!=='string')throw new Error('SQLITE_PROBE_INPUT_INVALID');
const library=process.platform==='darwin'?'/usr/lib/libsqlite3.dylib':process.platform==='linux'?'libsqlite3.so.0':null;
if(library===null)throw new Error('SQLITE_PROBE_PLATFORM_NOT_SELECTED');
const native=koffi.load(library),fn=(signature:string)=>native.func(signature);
const api={open:fn('int sqlite3_open_v2(const char *file, _Out_ void **db, int flags, const char *vfs)'),close:fn('int sqlite3_close(void *db)'),exec:fn('int sqlite3_exec(void *db, const char *sql, void *callback, void *data, void *message)'),prepare:fn('int sqlite3_prepare_v2(void *db, const char *sql, int bytes, _Out_ void **stmt, void *tail)'),step:fn('int sqlite3_step(void *stmt)'),finalize:fn('int sqlite3_finalize(void *stmt)'),columns:fn('int sqlite3_column_count(void *stmt)'),columnType:fn('int sqlite3_column_type(void *stmt, int column)'),integer:fn('int64_t sqlite3_column_int64(void *stmt, int column)'),real:fn('double sqlite3_column_double(void *stmt, int column)'),text:fn('const void *sqlite3_column_text(void *stmt, int column)'),blob:fn('const void *sqlite3_column_blob(void *stmt, int column)'),bytes:fn('int sqlite3_column_bytes(void *stmt, int column)'),resultInteger:fn('void sqlite3_result_int64(void *context, int64_t result)'),extended:fn('int sqlite3_extended_errcode(void *db)')};
const Auth=koffi.proto('int ProbeAuthorizer(void *data, int action, const char *arg1, const char *arg2, const char *database, const char *trigger)');
const Scalar=koffi.proto('void ProbeScalar(void *context, int argc, void *argv)');
const setAuthorizer=native.func('sqlite3_set_authorizer','int',['void*',koffi.pointer(Auth),'void*']);
const createFunction=native.func('sqlite3_create_function_v2','int',['void*','str','int','int','void*',koffi.pointer(Scalar),'void*','void*','void*']);
let db:unknown,words:Int32Array|undefined,denyBegin=false,denyFts=false,gateRead=false,throwRead=false,callbackFailed=false;
function authorize(action:number,arg1:string|null):number{
  if(words===undefined)return 0;
  Atomics.add(words,0,1);
  if(action===22&&arg1==='BEGIN'){Atomics.add(words,1,1);if(denyBegin)return 1;}
  if(action===18&&arg1==='literature_search'){Atomics.add(words,2,1);if(denyFts)return 1;}
  if(action===20&&arg1==='reading_states'){
    Atomics.add(words,3,1);
    if(throwRead)throw new Error('synthetic callback failure');
    if(gateRead&&Atomics.compareExchange(words,4,0,1)===0){
      port.postMessage({type:'gateEntered'});
      if(Atomics.wait(words,5,0,20000)==='timed-out'){Atomics.store(words,6,1);return 1;}
    }
  }
  return 0;
}
// Koffi defaults to zero after an uncaught callback exception. SQLite treats
// zero as authorization: convert callback failures to a real DENY instead.
const auth=koffi.register((_data:unknown,action:number,arg1:string|null)=>{try{return authorize(action,arg1);}catch{callbackFailed=true;return 1;}},koffi.pointer(Auth));
const scalar=koffi.register((context:unknown)=>api.resultInteger(context,9007199254740993n),koffi.pointer(Scalar));
function check(code:number,operation:string){if(code===0)return;throw Object.assign(new Error('SQLITE_PROBE_'+operation),{sqliteCode:code,sqliteExtendedCode:db==null?code:api.extended(db)});}
function bytes(pointer:unknown,length:number):Uint8Array{
  if(length===0)return new Uint8Array();
  const value:unknown=koffi.decode(pointer,koffi.array('uint8_t',length));
  if(value instanceof Uint8Array)return new Uint8Array(value);
  if(Array.isArray(value)&&value.every(byte=>typeof byte==='number'&&Number.isInteger(byte)&&byte>=0&&byte<=255))return Uint8Array.from(value);
  throw new Error('SQLITE_PROBE_BYTES_INVALID');
}
function query(sql:string){const output:unknown[]=[null];check(api.prepare(db,sql,-1,output,null),'PREPARE');const statement=output[0],rows:(null|bigint|number|string|Uint8Array)[][]=[];
  try{for(;;){const code:number=api.step(statement);if(code===101)return rows;if(code!==100)check(code,'STEP');const row:(null|bigint|number|string|Uint8Array)[]=[];
    for(let i=0;i<api.columns(statement);i++)switch(api.columnType(statement,i)){
      case 1:row.push(BigInt(api.integer(statement,i)));break;
      case 2:row.push(api.real(statement,i));break;
      case 3:{const pointer=api.text(statement,i),length:number=api.bytes(statement,i);try{row.push(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes(pointer,length)));}catch(cause){throw new Error('SQLITE_PROBE_INVALID_TEXT',{cause});}break;}
      case 4:{const pointer=api.blob(statement,i);row.push(bytes(pointer,api.bytes(statement,i)));break;}
      case 5:row.push(null);break;
      default:throw new Error('SQLITE_PROBE_STORAGE_CLASS_INVALID');
    }rows.push(row);
  }}finally{api.finalize(statement);}
}
function close(){if(db==null)return;check(setAuthorizer(db,null,null),'CLEAR_AUTHORIZER');check(api.close(db),'CLOSE');db=null;koffi.unregister(auth);koffi.unregister(scalar);}
try{const output:unknown[]=[null];const status:number=api.open(input.filename,output,2|4|0x10000,null);db=output[0];check(status,'OPEN');check(createFunction(db,'ra_callback_probe',0,1|0x800|0x200000,null,scalar,null,null,null),'FUNCTION');}
catch(cause){try{close();}catch{}throw cause;}
port.on('message',(message:unknown)=>{
  if(message===null||typeof message!=='object'||!('id'in message)||typeof message.id!=='number'||!('type'in message)||typeof message.type!=='string')return;
  const id=message.id;
  try{if(db==null)throw new Error('SQLITE_PROBE_CLOSED');let value:unknown;
    if(message.type==='query'&&'sql'in message&&typeof message.sql==='string')value=query(message.sql);
    else if(message.type==='exec'&&'sql'in message&&typeof message.sql==='string'){check(api.exec(db,message.sql,null,null,null),'EXEC');value=null;}
    else if(message.type==='observe'&&'buffer'in message&&message.buffer instanceof SharedArrayBuffer){words=new Int32Array(message.buffer);if(words.length!==7)throw new Error('SQLITE_PROBE_WORDS_INVALID');denyBegin='denyBegin'in message&&message.denyBegin===true;denyFts='denyFts'in message&&message.denyFts===true;gateRead='gateRead'in message&&message.gateRead===true;throwRead='throwRead'in message&&message.throwRead===true;callbackFailed=false;check(setAuthorizer(db,auth,null),'AUTHORIZER');value=null;}
    else if(message.type==='close'){close();value={closed:true};}
    else throw new Error('SQLITE_PROBE_MESSAGE_INVALID');
    port.postMessage({type:'result',id,value});if(message.type==='close')port.close();
  }catch(cause){const error=cause instanceof Error?cause:new Error('SQLITE_PROBE_FAILURE');port.postMessage({type:'failure',id,code:error.message,callbackFailed,sqliteCode:'sqliteCode'in error?error.sqliteCode:null,sqliteExtendedCode:'sqliteExtendedCode'in error?error.sqliteExtendedCode:null});}
});
port.postMessage({type:'ready',library,version:fn('const char *sqlite3_libversion()')(),sourceId:fn('const char *sqlite3_sourceid()')()});
