// Original bootstrap execution and explicit single-transaction settlement. This adapter contains no host wait.
import type {BootstrapInputV1,BootstrapPhaseV1,BootstrapPreparationV1,ConceptCallKeyV1,PreparedConceptV1,ConceptIdentitySlotsV1,BootstrapRejectionV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import type {KnowledgeConcept} from '@research-assistant/workbench-backend-sdk/knowledge-snapshot';
import type {NalRule,NalState} from '@research-assistant/workbench-backend-sdk/nal-state';
import type {DataRows,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import * as guardedTransaction from '../../data-interface/guarded-transaction.mts';
import {PluginDataError,writeIn,type ColumnCodec,type RowPolicy} from '../../data-interface/plugin-resources.mts';
import {OwnedTransaction} from '../../hbs-storage/boundary.mts';
import type {AcceptedDataResource} from '../data.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {BootstrapFailure,BootstrapProblem,type FailureContext} from './outcome.mts';
import {CaptureError} from './error.mts';
import type {BootstrapResources,PreparedBootstrapFacts} from './index.mts';
import * as rows from './rows.mts';
import * as concepts from './execute/concept.mts';
import * as legacy from './execute/legacy.mts';
import * as load from './execute/load.mts';
import * as semantic from './execute/semantic.mts';
type ApplyResult = {Ok:NalState}|{Err:BootstrapFailure};
export class Execution{
 context:FailureContext='network';statementCursor=0;
 constructor(readonly db:Connection,readonly resources:BootstrapResources,readonly captured:PreparedBootstrapFacts,readonly input:BootstrapInputV1,readonly plan:BootstrapPreparationV1){}
 problem(phase:BootstrapPhaseV1,cause:unknown){if(!(cause instanceof CaptureError))throw cause;return BootstrapProblem.capture(phase,this.context,cause);}
 async read(phase:BootstrapPhaseV1,resource:AcceptedDataResource,args:DataValue[],policy:RowPolicy,codecs:readonly ColumnCodec[]):Promise<DataRows>{try{await this.captured.requireProbeIn(this.db,phase,resource,args);}catch(cause){throw this.problem(phase,cause);}try{return await rows.read(this.db,resource,args,policy,codecs);}catch(cause){throw this.problem(phase,cause);}}
 async readSource(phase:BootstrapPhaseV1,resource:AcceptedDataResource,args:DataValue[],policy:RowPolicy,codecs:readonly ColumnCodec[]){const actual=await this.read(phase,resource,args,policy,codecs);try{this.captured.checkSourceRows(phase,resource,args,actual);}catch(cause){throw this.problem(phase,cause);}return actual;}
 async write(phase:BootstrapPhaseV1,resource:AcceptedDataResource,args:DataValue[]){try{return await writeIn(this.db,resource,rows.call(resource,args));}catch(cause){if(!(cause instanceof PluginDataError))throw cause;throw this.problem(phase,new CaptureError('data',cause));}}
 hasIntent(key:ConceptCallKeyV1){return this.input.probes.concepts.some(value=>rustEqual(value.key,key));}
 async run(){await this.import();await this.repair();await this.cleanup();return this.finishState();}
 concept(key:ConceptCallKeyV1,context:FailureContext){return concepts.concept(this,key,context);}
 executeConcept(key:ConceptCallKeyV1){return concepts.executeConcept(this,key);}
 ensureTerm(...args:Parameters<typeof concepts.ensureTerm> extends[unknown,...infer Rest]?Rest:never){return concepts.ensureTerm(this,...args);}
 readTerm(id:string){return concepts.readTerm(this,id);}
 saveSnapshot(...args:Parameters<typeof concepts.saveSnapshot> extends[unknown,...infer Rest]?Rest:never){return concepts.saveSnapshot(this,...args);}
 conceptReject(phase:BootstrapPhaseV1,reason:BootstrapRejectionV1){return concepts.conceptReject(this,phase,reason);}
 semantic(prepared:PreparedConceptV1,actual:KnowledgeConcept,slots:ConceptIdentitySlotsV1){return semantic.semantic(this,prepared,actual,slots);}
 semanticRenderStop(key:ConceptCallKeyV1){return semantic.semanticRenderStop(this,key);}
 loadAt(phase:BootstrapPhaseV1){return load.loadAt(this,phase);}
 linkAnnotations(){return load.linkAnnotations(this);}
 mutationState(projection:readonly NalRule[]){return load.mutationState(this,projection);}
 cleanup(){return load.cleanup(this);}
 finishState(){return load.finishState(this);}
 import(){return legacy.importLegacy(this);}
 insertStatements(...args:Parameters<typeof legacy.insertStatements> extends[unknown,...infer Rest]?Rest:never){return legacy.insertStatements(this,...args);}
 repair(){return legacy.repair(this);}
}
export async function executeIn(tx:Connection,resources:BootstrapResources,captured:PreparedBootstrapFacts,input:BootstrapInputV1,plan:BootstrapPreparationV1){try{await captured.recheckIn(tx);}catch(cause){if(!(cause instanceof CaptureError))throw cause;throw BootstrapProblem.capture('legacyHeader','network',cause);}if(!rustEqual(input.source,captured.source)||!rustEqual(input.facts,captured.facts))throw BootstrapProblem.binding('legacyHeader','coherent-input');return new Execution(tx,resources,captured,input,plan).run();}
export const loadLinkAnnotationsIn=(tx:Connection,resources:BootstrapResources,captured:PreparedBootstrapFacts,input:BootstrapInputV1,plan:BootstrapPreparationV1)=>new Execution(tx,resources,captured,input,plan).linkAnnotations();
export const loadMutationStateIn=(tx:Connection,resources:BootstrapResources,captured:PreparedBootstrapFacts,input:BootstrapInputV1,plan:BootstrapPreparationV1,rules:readonly NalRule[])=>new Execution(tx,resources,captured,input,plan).mutationState(rules);
export async function apply(guard:DatabaseGuard,resources:BootstrapResources,captured:PreparedBootstrapFacts,input:BootstrapInputV1,plan:BootstrapPreparationV1):Promise<NalState>{const result=await guardedTransaction.run(guard,connection=>run(connection,resources,captured,input,plan));if('Err'in result)throw result.Err;return result.Ok;}
async function run(db:Connection,resources:BootstrapResources,captured:PreparedBootstrapFacts,input:BootstrapInputV1,plan:BootstrapPreparationV1):Promise<{value:ApplyResult;unknown:boolean}>{const wasAutocommit=!db.inTransaction;let tx:OwnedTransaction;try{tx=await OwnedTransaction.begin(db);}catch(cause){const unknown=wasAutocommit&&db.inTransaction;return{value:{Err:new BootstrapFailure(transactionProblem('legacyHeader','begin',cause),unknown?{status:'unknown',observedRevision:null}:{status:'notStarted'})},unknown};}tx.ignoreDrop();try{let state:NalState;try{state=await executeIn(db,resources,captured,input,plan);}catch(cause){if(!(cause instanceof BootstrapProblem))throw cause;return await failed(db,cause,()=>tx.rollback(),null);}const observed=state.revision;try{await tx.commit();}catch(cause){const problem=transactionProblem('finalLoad','commit',cause);if(!db.inTransaction)return{value:{Err:new BootstrapFailure(problem,{status:'unknown',observedRevision:observed})},unknown:true};return await failed(db,problem,()=>db.exec('ROLLBACK'),observed);}if(db.inTransaction)return{value:{Err:new BootstrapFailure(new BootstrapProblem('finalLoad','network',{kind:'database',diagnostic:SafeDatabaseError.invariant('nal_bootstrap_transaction_unsettled','commit')}),{status:'unknown',observedRevision:observed})},unknown:true};return{value:{Ok:state},unknown:false};}finally{await tx[Symbol.asyncDispose]();}}
function transactionProblem(phase:BootstrapPhaseV1,operation:string,error:unknown){return new BootstrapProblem(phase,'network',{kind:'database',diagnostic:SafeDatabaseError.sql(operation,error)});}
async function failed(db:Connection,problem:BootstrapProblem,rollback:()=>Promise<unknown>,observed:bigint|null):Promise<{value:{Err:BootstrapFailure};unknown:boolean}>{let rollbackError:SafeDatabaseError|null=null;try{await rollback();if(db.inTransaction)rollbackError=SafeDatabaseError.invariant('nal_bootstrap_transaction_unsettled','rollback');}catch(cause){rollbackError=SafeDatabaseError.sql('rollback',cause);}const unknown=rollbackError!==null;return{value:{Err:new BootstrapFailure(problem,unknown?{status:'unknown',observedRevision:observed}:{status:'rolledBack'},rollbackError)},unknown};}
