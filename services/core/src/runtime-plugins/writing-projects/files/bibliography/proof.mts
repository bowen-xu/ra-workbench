// Original core/runtime_plugins/writing_projects/files/bibliography/proof.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import {Runtime,original,type Need} from '../bibliography.mts';
import {rows} from './read.mts';
import {rowText} from '../bibliography-entries.mts';
import type {Connection} from '../../../../storage/connection.mts';
import {PluginDataError} from '../../../../data-interface/plugin-resources.mts';
import {TextFileError} from '../../../../scoped-text-files.mts';
import {WritingError} from '../../../../agent/writing-error.mts';
import {StorageError} from '../../../../storage/error.mts';
import {DataError} from '../../../../data-interface/error.mts';
import {Flow,Failure,FailureCause} from '../../../../ai/structured-resource-validation/flow.mts';
import {dataFailure} from '../../index.mts';
import type {SourceStat,PublicationProof} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
const QUERIES=['project-bibliography-proof-files.v1.sql','project-bibliography-proof-entries.v1.sql','project-bibliography-proof-members.v1.sql','project-bibliography-proof-bindings.v1.sql'] as const;
function pluginError(cause:unknown):PluginDataError{if(!(cause instanceof PluginDataError))throw cause;return cause;}
export async function proofRows(runtime:Runtime,db:Connection):Promise<PublicationProof['rows']>{
 const captured:PublicationProof['rows'][number][]=[];
 for(const name of QUERIES)captured.push(await rows(runtime,db,name,[runtime.operation.manuscriptId],row=>row.map((value,index)=>value===null?null:rowText(row,index))));
 const [files,entries,members,bindings]=captured;
 if(files===undefined||entries===undefined||members===undefined||bindings===undefined)throw new Error('four reviewed proof queries');
 return [files,entries,members,bindings];
}
export async function sourceStats(runtime:Runtime,paths:readonly string[]):Promise<readonly SourceStat[]|null>{
 const values:SourceStat[]=[];
 for(const path of paths){try{
  const stat=await runtime.operation.store.manuscriptFiles(runtime.operation.manuscriptId).stat(path);
  values.push({path,dev:stat.dev,ino:stat.ino,len:stat.len,mtime:stat.mtime,mtimeNsec:stat.mtimeNsec,ctime:stat.ctime,ctimeNsec:stat.ctimeNsec});
 }catch(cause){if(!(cause instanceof TextFileError))throw cause;return null;}}
 return values;
}
export async function fingerprint(runtime:Runtime){
 if(process.platform==='win32')return null;
 const facts=await runtime.read(async(db,reader)=>{
  const [project,manuscript]=await runtime.project(db,reader);
  let captured;try{captured=await proofRows(runtime,db);}catch(cause){throw original(cause,'Database');}
  let files;try{files=await runtime.operation.resources.files(db,runtime.operation.manuscriptId);}catch(cause){
   const error=pluginError(cause),unavailable=new DataError('Unavailable');
   throw Flow.fail<WritingError,Need>(new Failure(new WritingError('Storage',new StorageError('DataInterface',unavailable.message,unavailable)),FailureCause.SourceData(error)));
  }
  const decision=reader.call({kind:'listFiles',manuscriptId:runtime.operation.manuscriptId,manuscript,files});
  if(decision.kind!=='files')return reader.mismatch();
  const proof:PublicationProof={root:project.rootPath,files:decision.files,rows:captured,stats:{kind:'unqueried'}};
  return {manuscript,files,proof};
 });
 const requested=await runtime.publicationDecision({kind:'proof',input:facts.proof});
 if(requested.kind!=='needStats')throw runtime.mismatch();
 const paths=requested.paths,stats=await sourceStats(runtime,paths);if(stats===null)return null;
 const decision=await runtime.publicationDecision({kind:'proof',input:{...facts.proof,stats:{kind:'ready',values:stats}}});
 if(decision.kind!=='proof')throw runtime.mismatch();
 {
  await using db=await runtime.connection();
  let manuscript;try{manuscript=await runtime.operation.resources.projects.get(db.raw,runtime.operation.manuscriptId);}catch(cause){throw dataFailure(pluginError(cause));}
  if(!isDeepStrictEqual(manuscript,facts.manuscript))return null;
  let current;try{current=await proofRows(runtime,db.raw);}catch(cause){
   if(cause instanceof WritingError)throw runtime.error(cause);
   if(!(cause instanceof Error)||cause instanceof Flow)throw cause;
   throw runtime.error(new WritingError('Database',cause));
  }
  if(!isDeepStrictEqual(current,facts.proof.rows))return null;
  let files;try{files=await runtime.operation.resources.files(db.raw,runtime.operation.manuscriptId);}catch(cause){throw dataFailure(pluginError(cause));}
  if(!isDeepStrictEqual(files,facts.files))return null;
 }
 if(!isDeepStrictEqual(await sourceStats(runtime,paths),stats))return null;
 return decision.fingerprint;
}
