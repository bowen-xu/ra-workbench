import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {KnowledgeValidationInputV1Serde} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
// Original request-local knowledge observation replay. It never broadens a frozen input or substitutes domain rules.
import {traceError} from '../service-error.mts';
import type {Concept} from '@research-assistant/workbench-backend-sdk/concepts';
import type {KnowledgeValidationInputV1 as Input,KnowledgeValidationDecisionV1 as Decision} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import {PaperFoundationSimilaritySerde,type PaperFoundationSimilarity} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms';
import {FoundationRejectionV1Serde,type FoundationRejectionV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/foundations';
import {decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {defineSerde,writeShape,type SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {Connection} from '../../../storage/connection.mts';
import {AiError} from '../../../ai/error.mts';
import {KnowledgeError,KnowledgeCommandError} from '../../../ai/knowledge-contracts.mts';
import type {DecisionOrigin} from '../../../ai/structured-resource-validation/flow.mts';
import {ConceptResources,ConceptFailure,registerAcceptedSemantic} from '../../literature-concepts/index.mts';
import {PromotionError,validationRejection,type KnowledgePolicy} from '../../literature-knowledge-promotion/index.mts';
import type {LiteratureTraceService} from '../service.mts';
import {identified,technical} from './concept-capture.mts';
interface Observation{input:Input;decision:Decision;origin:DecisionOrigin}
const FoundationResultSerde=defineSerde<SerdeResult<readonly PaperFoundationSimilarity[],FoundationRejectionV1>>({kind:'enum',variants:[{name:'Ok',shape:{kind:'array',item:{kind:'ref',resolve:()=>PaperFoundationSimilaritySerde.shape}}},{name:'Err',shape:{kind:'ref',resolve:()=>FoundationRejectionV1Serde.shape}}]});
const PauseSerde=defineSerde<readonly [bigint,Input]>({kind:'tuple',items:[{kind:'usize'},KnowledgeValidationInputV1Serde.shape]});
export class NativeKnowledgePolicy implements KnowledgePolicy<readonly[bigint,Input]>{
 static pause(error:PromotionError<unknown>):readonly [bigint,Input] {
  if(error.kind!=='Need')throw error;
  try{return PauseSerde.decode(encodeJsonValue(writeShape(PauseSerde.shape,error.need)));}catch{throw error;}
 }
 readonly observations:Observation[]=[];
 constructor(readonly semantic:ConceptResources|null,readonly sourceMessage:string){}
 static new(semantic:ConceptResources|null,message:string){return new NativeKnowledgePolicy(semantic,message);}
 decide(ordinal:bigint,input:Input):Decision{const observed=this.observations[Number(ordinal)];if(observed===undefined)throw new PromotionError('Need',[ordinal,input]);if(!rustEqual(observed.input,input))throw new PromotionError('Failed',identified('plugin_host_source_changed',this.sourceMessage,observed.origin));const message=validationRejection(observed.decision);if(message!==null)throw new PromotionError('Failed',identified('invalid_input',message,observed.origin));const decision=observed.decision;if(decision.kind==='foundationComparison'){if('Err'in decision.result)throw new PromotionError('Failed',identified('plugin_host_result_encoding_failed',decision.result.Err,observed.origin));let decoded;try{decoded=decodePayload(decision.result.Ok,FoundationResultSerde);}catch(cause){throw new PromotionError('Failed',identified('plugin_host_response_mismatch',String(cause),observed.origin));}if('Err'in decoded){const reason=decoded.Err,code=reason.kind==='notFound'?'not_found':'invalid_input',error=reason.kind==='notFound'?new KnowledgeError('NotFound'):new KnowledgeError('InvalidInput',reason.message),failure=KnowledgeCommandError.from(error).intoNative().package(observed.origin.packageKey);failure.instanceId=observed.origin.instanceId;failure.requestId=observed.origin.nativeRequestId;throw new PromotionError('Failed',new AiError('NativeWorkflow',{code,failure}));}}if(decision.kind==='definitionRevision'&&decision.rejection!==null){const reason=decision.rejection,code=reason.kind==='newExpectedRevision'?'invalid_input':'revision_conflict',message=reason.kind==='newExpectedRevision'?'新建定义不能指定 expectedRevision':`对象版本冲突；当前版本为 ${reason.currentRevision}`,failure=NativeKnowledgePolicy.revisionFailure(code,message,observed.origin);failure.currentRevision=reason.kind==='conflict'?reason.currentRevision:null;throw new PromotionError('Failed',new AiError('NativeWorkflow',{code,failure}));}if(decision.kind==='relationRevision'&&decision.rejection!==null){const reason=decision.rejection,code=reason.kind==='conflict'?'revision_conflict':'invalid_input',message=reason.kind==='newExpectedRevision'?'新建关系不能指定现有 revision':reason.kind==='missingExpectedRevision'?'修改关系必须提供 expectedRevision':`对象版本冲突；当前版本为 ${reason.currentRevision}`,failure=NativeKnowledgePolicy.revisionFailure(code,message,observed.origin);failure.currentRevision=reason.kind==='conflict'?reason.currentRevision:null;throw new PromotionError('Failed',new AiError('NativeWorkflow',{code,failure}));}return structuredClone(decision);}
 async registerSemantic(tx:Connection,concept:Concept){if(this.semantic===null)throw new PromotionError('Failed',new AiError('TemporaryUnavailable'));try{await registerAcceptedSemantic(tx,this.semantic,concept);}catch(failure){if(!(failure instanceof ConceptFailure))throw failure;throw new PromotionError('Failed',technical(failure.native()));}}
 remember(input:Input,decision:Decision,origin:DecisionOrigin){this.observations.push({input,decision,origin});}
 private static revisionFailure(code:string,message:string,origin:DecisionOrigin){const failure=traceError(code,message).package(origin.packageKey);failure.instanceId=origin.instanceId;failure.requestId=origin.nativeRequestId;return failure;}
}
