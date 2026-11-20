// Original deferred undo transaction preserves explicit commit and rollback observations.
import {createHash} from 'node:crypto';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guardedRun} from '../../data-interface/guarded-transaction.mts';
import {writeIn} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AcceptedDataResource} from '../data.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {PreparedDuplicateUndoV1} from '@research-assistant/workbench-backend-sdk/duplicate-undo';
import {CollectionMembershipSerde,CollectionAssignmentSerde} from '@research-assistant/workbench-backend-sdk/duplicate-merge';
import {NalStatementSerde} from '@research-assistant/workbench-backend-sdk/nal-state';
import {NalAnnotationSerde} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {defineSerde,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {UndoProblem,UndoFailure,type UndoPhase} from './outcome.mts';
import type {UndoResources} from './resources.mts';
import * as load from './load.mts';
import type {CapturedUndo} from './load.mts';
import {inner} from './execute/inner.mts';
import {restore} from './execute/restore.mts';
const vector=<T,>(serde:Serde<T>)=>defineSerde<readonly T[]>({kind:'array',item:serde.shape});
export class Execution{constructor(readonly tx:Connection,readonly resources:UndoResources,readonly captured:CapturedUndo,readonly plan:PreparedDuplicateUndoV1){}async write(phase:UndoPhase,resource:AcceptedDataResource,args:readonly DataValue[]){try{await writeIn(this.tx,resource,load.call(resource,args));}catch(cause){throw UndoProblem.data(phase,cause);}}async run(){await inner(this);await restore(this);}}
export function checkPlan(captured:CapturedUndo,plan:PreparedDuplicateUndoV1){if(createHash('sha256').update(captured.snapshotJson).digest('hex')!==plan.snapshotSha256)throw UndoProblem.binding('preparation','snapshot-identity');const snapshot=captured.snapshot.classification,current=plan.classification,mismatch=()=>UndoProblem.binding('preparation','snapshot-layout');if(snapshot===null||current===null){if(snapshot!==current)throw mismatch();return;}if(load.encode(snapshot.afterMemberships,'preparation',vector(CollectionMembershipSerde))!==current.expectedMembershipsJson||load.encode(snapshot.afterAssignments,'preparation',vector(CollectionAssignmentSerde))!==current.expectedAssignmentsJson)throw mismatch();if(snapshot.nal===null||current.nal===null){if(snapshot.nal!==current.nal)throw mismatch();return;}if(load.encode(snapshot.nal.after,'preparation',vector(NalStatementSerde))!==current.nal.expectedStatementsJson||load.encode(snapshot.nal.after_annotations,'preparation',vector(NalAnnotationSerde))!==current.nal.expectedAnnotationsJson)throw mismatch();}
export async function apply(guard:DatabaseGuard,resources:UndoResources,captured:CapturedUndo,plan:PreparedDuplicateUndoV1){try{checkPlan(captured,plan);}catch(cause){if(!(cause instanceof UndoProblem))throw cause;throw new UndoFailure(cause,'notStarted');}const result=await guardedRun(guard,db=>run(db,resources,captured,plan));if('Err'in result)throw result.Err;}
type Result={Ok:null}|{Err:UndoFailure};
async function run(db:Connection,resources:UndoResources,captured:CapturedUndo,plan:PreparedDuplicateUndoV1):Promise<{value:Result;unknown:boolean}>{const wasAutocommit=!db.inTransaction;try{await db.exec('begin');}catch(cause){const unknown=wasAutocommit&&db.inTransaction;return{value:{Err:new UndoFailure(UndoProblem.sql('begin','begin',cause),unknown?'unknown':'notStarted')},unknown};}try{await new Execution(db,resources,captured,plan).run();}catch(cause){if(!(cause instanceof UndoProblem))throw cause;return failed(db,cause);}try{await db.exec('commit');}catch(cause){const problem=UndoProblem.sql('commit','commit',cause);if(!db.inTransaction)return{value:{Err:new UndoFailure(problem,'unknown')},unknown:true};return failed(db,problem);}if(db.inTransaction)return{value:{Err:new UndoFailure(new UndoProblem('commit',{kind:'database',diagnostic:SafeDatabaseError.invariant('duplicate_undo_transaction_unsettled','commit')}),'unknown')},unknown:true};return{value:{Ok:null},unknown:false};}
async function failed(db:Connection,problem:UndoProblem):Promise<{value:Result;unknown:boolean}>{let rollbackError:SafeDatabaseError|null=null;try{await db.exec('ROLLBACK');if(db.inTransaction)rollbackError=SafeDatabaseError.invariant('duplicate_undo_transaction_unsettled','rollback');}catch(cause){rollbackError=SafeDatabaseError.sql('rollback',cause);}const unknown=rollbackError!==null;return{value:{Err:new UndoFailure(problem,unknown?'unknown':'rolledBack',rollbackError)},unknown};}
