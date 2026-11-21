import {type MutableDto} from '../../../serde-value.mts';
import {copyDto} from '../../../serde-value.mts';
/** All original evidence_write.rs setup/draft/source/call/save/create/link/links/claims/counts/outcome helpers. */
import assert from 'node:assert/strict';import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {ClaimDraftSerde,type ClaimDraft,type NewEvidenceDraft} from '@research-assistant/workbench-backend-sdk/evidence-write';import type {ClaimsRequest} from '../../../../../src/runtime-plugins/literature-claims/index.mts';import type {NativeHostError} from '../../../../../src/runtime-plugins/native/diagnostics.mts';import {fixture,withDb,rowValues,object,type Fixture} from './actual-matrix-fixture.mts';
export {fixture as setup};
export function draft(){return copyDto(ClaimDraftSerde.decode(encodeJsonValue({projectId:'matrix-project',statement:' Human claim Ω ',changeReason:' manual_from_overview_source '})));}
export function source(stance:string):MutableDto<NewEvidenceDraft>{return copyDto<NewEvidenceDraft>({anchorId:'matrix-first-anchor',stance,rationale:' Manually chosen Ω '});}
export function call(f:Fixture,request:ClaimsRequest){return f.service.evidenceWrite(f.store.sharedAgentConnection(),f.key,request);}
export async function save(f:Fixture,draft:ClaimDraft){const value=await call(f,{kind:'save',draft});assert.equal(value.kind,'claim');if(value.kind!=='claim')assert.fail('claim result');return value.claim;}
export async function create(f:Fixture,claim:ClaimDraft,evidence:NewEvidenceDraft){const value=await call(f,{kind:'create',claim,evidence});assert.equal(value.kind,'claim');if(value.kind!=='claim')assert.fail('claim result');return value.claim;}
export async function link(f:Fixture,id:string,stance:string,rationale:string){const value=await call(f,{kind:'link',draft:{claimId:id,anchorId:'matrix-first-anchor',stance,rationale}});assert.equal(value.kind,'link');if(value.kind!=='link')assert.fail('link result');return value.link;}
export async function links(f:Fixture,id:string){const value=await f.service.evidenceRead(f.store.sharedAgentConnection(),f.key,{kind:'links',claimId:id});assert.equal(value.kind,'links');if(value.kind!=='links')assert.fail('link list');return value.links;}
export async function claims(f:Fixture){const value=await f.service.evidenceRead(f.store.sharedAgentConnection(),f.key,{kind:'claims',projectId:'matrix-project'});assert.equal(value.kind,'claims');if(value.kind!=='claims')assert.fail('claim list');return value.claims;}
export function counts(f:Fixture){return withDb(f.store,db=>rowValues(db,"select (select count(*) from claims),(select count(*) from research_object_revisions where object_kind='claim'),(select count(*) from evidence_links)"));}
export function outcome(error:NativeHostError){return object(error.toJSON().evidenceWrite);}
