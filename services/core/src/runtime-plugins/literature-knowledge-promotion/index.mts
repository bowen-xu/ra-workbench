// Original accepted-knowledge owner; every write uses the existing caller-owned review transaction.
import type {Connection} from '../../storage/connection.mts';
import {AiError} from '../../ai/error.mts';
import {KnowledgeError} from '../../ai/knowledge-contracts.mts';
import type {KnowledgePromotionV1,KnowledgeValidationDecisionV1 as Decision,KnowledgeValidationInputV1 as Input,AiConceptPromotion,AiDefinitionPromotion,AiRelationPromotion} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import type {Concept,NewConceptDetails} from '@research-assistant/workbench-backend-sdk/concepts';
import type {ConceptCaptureDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/capture';
import type {DefinitionClaimDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/manual';
import type {RelationAssertionDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import type {IdentityRequestV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/identity';
import type {AiPaperConceptPromotion,AiPaperSurfaceFormPromotion,AiPaperDefinitionPromotion} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/paper';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {KnowledgeSql} from './resources.mts';
import {KnowledgeRead} from './read.mts';
import * as validation from './validation.mts';
import * as concept from './concept.mts';
import * as evidence from './evidence.mts';
import * as acceptance from './acceptance.mts';
import * as paper from './paper.mts';
import * as capture from './capture.mts';
import * as manual from './manual.mts';
import * as identity from './identity.mts';
import * as relation from './relation.mts';
export {KnowledgeSql};
type PromotionValue<P> = {kind: 'Failed'; detail: AiError} | {kind: 'Need'; detail: P};
export class PromotionError<P> extends Error {
  readonly kind: 'Failed' | 'Need';
  readonly detail: AiError | P;
  readonly #value: PromotionValue<P>;
  constructor(...args: [kind: 'Failed', detail: AiError] | [kind: 'Need', detail: P]) {
    const value: PromotionValue<P> = args[0] === 'Failed' ? {kind: 'Failed', detail: args[1]} : {kind: 'Need', detail: args[1]};
    super(value.kind === 'Failed' ? value.detail.message : 'knowledge policy observation required');
    this.name = 'PromotionError'; this.kind = value.kind; this.detail = value.detail; this.#value = value;
  }
  get error(): AiError {if (this.#value.kind !== 'Failed') throw this; return this.#value.detail;}
  get need(): P {if (this.#value.kind !== 'Need') throw this; return this.#value.detail;}
  static Failed(error: AiError): PromotionError<never> {return new PromotionError<never>('Failed', error);}
  static Need<P>(need: P): PromotionError<P> {return new PromotionError('Need', need);}
  static fromKnowledge<P>(error: KnowledgeError): PromotionError<P> {return new PromotionError<P>('Failed', AiError.fromKnowledge(error));}
  static fromDatabase<P>(error: unknown): PromotionError<P> {return PromotionError.fromKnowledge<P>(KnowledgeError.fromDatabase(error));}
}
export async function promoted<T,P=never>(run:()=>T|Promise<T>):Promise<T>{try{return await run();}catch(cause){if(cause instanceof KnowledgeError)throw PromotionError.fromKnowledge<P>(cause);throw cause;}}
export interface AiAcceptedKnowledgeTarget{kind:string;id:string;revision:bigint}
export interface DefinitionClaimOrigin{provenanceKind:string;editorKind:string;reason:string}
export interface KnowledgePolicy<P>{decide(ordinal:bigint,input:Input):Decision;registerSemantic(tx:Connection,concept:Concept):Promise<void>}
export class KnowledgeIo<P>{
  ordinal=0n;
  constructor(readonly db:Connection,readonly sql:KnowledgeSql,readonly policy:KnowledgePolicy<P>){}
  promote(plan:KnowledgePromotionV1,provenance:string):Promise<AiAcceptedKnowledgeTarget>{switch(plan.kind){case'paperConcept':return this.promoteAiPaperConcept(plan,provenance);case'concept':return this.promoteAiConcept(plan,provenance);case'definition':return this.promoteAiDefinition(plan,provenance);case'relation':return this.promoteAiRelation(plan,provenance);}}
  decide(input:Input){const ordinal=this.ordinal++;return this.policy.decide(ordinal,input);}
  paperPreparation(draft:AiPaperConceptPromotion){return validation.paperPreparation(this,draft);}
  checked(input:Input){return validation.checkedDecision(this.decide(input));}
  termPlan(text:string,language:string){return validation.termPlan(this,text,language);}
  details(details:NewConceptDetails){return validation.details(this,details);}
  definition(statement:string,scopeNote:string){return validation.definition(this,statement,scopeNote);}
  nameAvailable(name:string){return promoted(()=>validation.nameAvailable(this,name));}
  validateOriginAndAnchors(provenanceKind:string,anchorIds:readonly string[]){return promoted(()=>validation.validateOriginAndAnchors(this,provenanceKind,anchorIds));}
  relationNode(id:string){return promoted(()=>validation.relationNode(this,id));}
  termFrom(id:string){return new KnowledgeRead(this.db,this.sql).termFrom(id);}
  ensureTermWithOrigin(text:string,language:string,provenanceKind:string,editorKind:string,reason:string){return promoted(()=>concept.ensureTermWithOrigin(this,text,language,provenanceKind,editorKind,reason));}
  conceptFrom(id:string){return new KnowledgeRead(this.db,this.sql).conceptFrom(id);}
  insertConceptWithOrigin(termId:string,details:NewConceptDetails,provenanceKind:string,editorKind:string,reason:string){return promoted(()=>concept.insertConceptWithOrigin(this,termId,details,provenanceKind,editorKind,reason));}
  attachAliasToConcept(conceptId:string,termId:string,editorKind:string,reason:string){return promoted(()=>concept.attachAliasToConcept(this,conceptId,termId,editorKind,reason));}
  resolveActiveConceptId(id:string){return new KnowledgeRead(this.db,this.sql).resolveActiveConceptId(id);}
  termUsageFrom(id:string){return new KnowledgeRead(this.db,this.sql).termUsageFrom(id);}
  definitionClaimFrom(id:string){return new KnowledgeRead(this.db,this.sql).definitionClaimFrom(id);}
  insertDefinitionClaimWithOrigin(conceptId:string,statement:string,scopeNote:string,anchorIds:readonly string[],origin:DefinitionClaimOrigin){return promoted(()=>evidence.insertDefinitionClaimWithOrigin(this,conceptId,statement,scopeNote,anchorIds,origin));}
  insertPreparedDefinition(conceptId:string,statement:string,scopeNote:string,anchorIds:readonly string[],origin:DefinitionClaimOrigin){return promoted(()=>evidence.insertPreparedDefinition(this,conceptId,statement,scopeNote,anchorIds,origin));}
  saveRevision(objectKind:string,objectId:string,revision:bigint,snapshot:JsonValue,editorKind:string,reason:string){return promoted(()=>evidence.saveRevision(this,objectKind,objectId,revision,snapshot,editorKind,reason));}
  promoteAiConcept(draft:AiConceptPromotion,provenanceKind:string){return promoted(()=>acceptance.promoteAiConcept(this,draft,provenanceKind));}
  promoteAiDefinition(draft:AiDefinitionPromotion,provenanceKind:string){return promoted(()=>acceptance.promoteAiDefinition(this,draft,provenanceKind));}
  promoteAiRelation(draft:AiRelationPromotion,provenanceKind:string){return promoted(()=>acceptance.promoteAiRelation(this,draft,provenanceKind));}
  ensureTermUsage(termId:string,conceptId:string|null,anchorId:string,text:string,provenanceKind:string){return acceptance.ensureTermUsage(this,termId,conceptId,anchorId,text,provenanceKind);}
  ensureTermUsageWithOrigin(termId:string,conceptId:string|null,anchorId:string,text:string,origin:DefinitionClaimOrigin){return promoted(()=>acceptance.ensureTermUsageWithOrigin(this,termId,conceptId,anchorId,text,origin));}
  promoteAiPaperConcept(draft:AiPaperConceptPromotion,provenanceKind:string){return promoted(()=>paper.promoteAiPaperConcept(this,draft,provenanceKind));}
  attachPaperSurfaceForms(conceptId:string,forms:readonly AiPaperSurfaceFormPromotion[],provenanceKind:string){return paper.attachPaperSurfaceForms(this,conceptId,forms,provenanceKind);}
  attachPaperDefinitions(conceptId:string,definitions:readonly AiPaperDefinitionPromotion[],provenanceKind:string){return paper.attachPaperDefinitions(this,conceptId,definitions,provenanceKind);}
  capture(draft:ConceptCaptureDraft){return promoted(()=>capture.capture(this,draft));}
  saveDefinition(draft:DefinitionClaimDraft){return promoted(()=>manual.saveDefinition(this,draft));}
  writeIdentity(request:IdentityRequestV1){return promoted(()=>identity.writeIdentity(this,request));}
  mergeIdentity(draft:Parameters<typeof identity.mergeIdentity>[1]){return promoted(()=>identity.mergeIdentity(this,draft));}
  splitIdentity(draft:Parameters<typeof identity.splitIdentity>[1]){return promoted(()=>identity.splitIdentity(this,draft));}
  reviseIdentity(id:string,reason:string){return promoted(()=>identity.reviseIdentity(this,id,reason));}
  writeRelation(draft:RelationAssertionDraft,prepared:relation.PreparedRelation){return promoted(()=>relation.writeRelation(this,draft,prepared));}
}
export function validationRejection(decision:Decision):string|null{switch(decision.kind){case'foundationComparison':case'capture':case'definitionRevision':case'relationRevision':return null;case'relationNode':case'relationSearch':case'evolutionEvents':case'paperConcept':case'details':case'definition':return'Err'in decision.result?decision.result.Err:null;case'checked':return decision.rejection;case'term':return decision.prepared.rejection===null?null:validation.termRejectionMessage(decision.prepared.rejection);}}
