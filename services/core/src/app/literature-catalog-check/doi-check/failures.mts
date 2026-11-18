// Complete original doi_check/failures.rs; actual Native error and committed prefix.
import type {AppStore} from '../../../storage/index.mts';import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {jsonField} from '../../../notes/sql-values.mts';
import {array,getJob} from '../doi-check.mts';import * as fixture from './fixture.mts';import * as readback from './readback.mts';
export async function run(store:AppStore,service:LiteratureTraceService,key:string,calls:unknown[]){
 const before=await readback.snapshot(store),http=await fixture.http('404 Not Found','synthetic missing DOI');http.release.send();
 const reply=await fixture.preview(service,store.sharedAgentConnection(),key,fixture.RAW,null,http.url).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));fixture.checkRequest(await http.task);if(reply.ok)throw new Error('synthetic missing resolver unexpectedly produced a preview');
 const error=reply.error,progress=error.importJobs;if(progress==null)throw new Error('DOI failure lost its original committed prefix');const jobId=progress.jobId,resultId=progress.resultId;if(jobId==null)throw new Error('DOI failure lost job ID');if(resultId==null)throw new Error('DOI failure lost result ID');
 if(error.code!=='connector_error'||error.message!=='DOI 元数据请求失败：没有找到 DOI 元数据，请检查 DOI 是否正确'||error.packageKey!==key||!error.instanceId||!error.requestId||progress.headerCommitted!==true)throw new Error('resolver failure lost its original error or actual Native/job identity');
 const job=await getJob(store,service,key,jobId,calls);if(job.state!=='failed'||job.completedCount!==1n||job.results.length!==1||job.results[0]?.state!=='failed'||job.results[0]?.errorMessage!==error.message)throw new Error('resolver failure did not retain the committed header and failed result');
 const after=await readback.snapshot(store);for(const name of ['items','creators','creatorLinks','identifiers','tags','tagLinks','provenance','candidates','fts','duplicates','notePages','noteRevisions','noteLinks'])if(!rustEqual(before[name],after[name]))throw new Error('resolver failure changed unrelated data or the Core Note');
 if(!array(after.results,'missing failed results').some(row=>jsonField(row,'id')===resultId))throw new Error('known failed DOI result does not exist');return{error,job,sqlSnapshot:after};
}
