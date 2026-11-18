// Original metadata_check/scenarios.rs: five real consumer routes and provenance.
import type{AppStore}from'../../../storage/index.mts';import type{LiteratureTraceService}from'../../../runtime-plugins/literature-trace/service.mts';
import{CatalogDraftSerde}from'@research-assistant/workbench-backend-sdk/catalog-save';
import{type JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{rustEqual}from'@research-assistant/workbench-backend-sdk/rust-values';
import{apply,item,draftFromItem}from'../metadata-check.mts';import*as fixture from'./fixture.mts';import*as readback from'./readback.mts';
export async function run(store:AppStore,service:LiteratureTraceService,key:string,note:JsonValue,calls:JsonValue[]):Promise<JsonValue>{
 item(await apply(store,service,key,note,{kind:'confirm',itemId:fixture.MAIN,fieldNames:['title','title']},calls));
 if(!rustEqual(await readback.provenance(store,fixture.MAIN,'title'),['crossref','original-reference',true]))throw new Error('Confirm changed the original provenance source/reference');
 const scalar=item(await apply(store,service,key,note,{kind:'update',itemId:fixture.MAIN,patch:{fieldName:'title',value:'  Metadata scalar title  '}},calls));
 if(scalar.title!=='Metadata scalar title'||!rustEqual(await readback.provenance(store,fixture.MAIN,'title'),['user',null,true]))throw new Error('Update lost title normalization or confirmed-source policy');
 item(await apply(store,service,key,note,{kind:'update',itemId:fixture.MAIN,patch:{fieldName:'volume',value:'  Volume  '}},calls));
 if(!rustEqual(await readback.provenance(store,fixture.MAIN,'volume'),['user_edit',null,false]))throw new Error('Update lost the actual unconfirmed-source branch');
 const creators=item(await apply(store,service,key,note,{kind:'update',itemId:fixture.MAIN,patch:{fieldName:'creators',value:[{familyName:' Family ',givenName:' Given ',literalName:' Literal ',role:' editor '}]}},calls));
 if(creators.creators.length!==1||!rustEqual(creators.creators[0],{familyName:'Family',givenName:'Given',literalName:'Literal',role:' editor '}))throw new Error('Update changed creator trim/role semantics');
 const tags=item(await apply(store,service,key,note,{kind:'update',itemId:fixture.MAIN,patch:{fieldName:'tags',value:[' beta ','alpha',' ']}},calls));if(!rustEqual(tags.tags,['alpha','beta']))throw new Error('Update lost actual tag relations');
 const doi=item(await apply(store,service,key,note,{kind:'update',itemId:fixture.MAIN,patch:{fieldName:'doi',value:' \t '}},calls));
 if(doi.doi!==''||await readback.value<bigint>(store,"select count(*) from identifiers where item_id='metadata-cli-main' and kind='doi'")!==0n)throw new Error('empty DOI update inserted a normalized-empty identifier');
 const fullResult=await full(store,service,key,note,calls),fieldsResult=await fields(store,service,key,note,calls);
 await fixture.candidate(store,'metadata-cli-reject-null',fixture.MAIN,'null',false);
 const response=await apply(store,service,key,note,{kind:'reject',candidateId:'metadata-cli-reject-null'},calls);
 if(!rustEqual(response,{kind:'done'})||await readback.candidateState(store,'metadata-cli-reject-null')!=='rejected')throw new Error('Reject parsed a non-Draft JSON or lost the null-result branch');
 return{scalarRelationsEmptyDoi:true,confirmSourceReferencePreserved:true,full:fullResult,fields:fieldsResult,rejectNonDraftJsonNullResult:true};
}
async function full(store:AppStore,service:LiteratureTraceService,key:string,note:JsonValue,calls:JsonValue[]):Promise<JsonValue>{
 const candidate=fixture.draft(' Full candidate ');await fixture.candidate(store,'metadata-cli-full',null,Buffer.from(CatalogDraftSerde.encode(candidate)).toString('utf8'),true);
 const draft={...candidate,id:'metadata-cli-caller-must-not-create',sourceKind:'user',title:' Full user '},result=item(await apply(store,service,key,note,{kind:'fullApply',candidateId:'metadata-cli-full',draft},calls));
 if(result.id==='metadata-cli-caller-must-not-create'||result.title!=='Full user'||await readback.value<bigint>(store,"select count(*) from bibliographic_items where id='metadata-cli-caller-must-not-create'")!==0n||await readback.candidateState(store,'metadata-cli-full')!=='applied'||!rustEqual(await readback.provenance(store,result.id,'title'),['user','candidate-reference',true])||!rustEqual(await readback.provenance(store,result.id,'itemType'),['crossref','candidate-reference',true])||await readback.value<string>(store,"select state from import_jobs where id='metadata-cli-full-job'")!=='completed'||await readback.value<string>(store,"select item_id from import_results where id='metadata-cli-full-result'")!==result.id)throw new Error('FullApply lost header ownership, raw field-source comparison or acceptance');
 return{itemId:result.id,noneHeaderCreatedNewItem:true,callerIdSourceOverridden:true};
}
async function fields(store:AppStore,service:LiteratureTraceService,key:string,note:JsonValue,calls:JsonValue[]):Promise<JsonValue>{
 const draft={...fixture.draft('Fields baseline'),volume:' Candidate Volume ',issue:' Candidate Issue '};await fixture.candidate(store,'metadata-cli-review',fixture.FIELDS,Buffer.from(CatalogDraftSerde.encode(draft)).toString('utf8'),false);
 await readback.exec(store,"create temp trigger synthetic_metadata_cli_order after insert on metadata_provenance when new.item_id='metadata-cli-fields' begin insert into synthetic_metadata_cli_events(phase) values(new.field_name);end;");
 const reviewed=item(await apply(store,service,key,note,{kind:'fieldsApply',candidateId:'metadata-cli-review',decisions:[{fieldName:'volume',choice:'candidate'},{fieldName:'issue',choice:'candidate'}],candidateTrust:'reviewable'},calls));await readback.exec(store,'drop trigger synthetic_metadata_cli_order;');
 if(reviewed.volume!=='Candidate Volume'||reviewed.issue!=='Candidate Issue'||await readback.value<string>(store,"select group_concat(phase,',') from (select phase from synthetic_metadata_cli_events order by seq)")!=='volume,issue'||!rustEqual(await readback.provenance(store,fixture.FIELDS,'volume'),['crossref','candidate-reference',false]))throw new Error('FieldsApply changed input order or reviewable source policy');
 const trusted={...draftFromItem(reviewed),pages:' Trusted pages '};await fixture.candidate(store,'metadata-cli-trusted',fixture.FIELDS,Buffer.from(CatalogDraftSerde.encode(trusted)).toString('utf8'),false);
 const current=item(await apply(store,service,key,note,{kind:'fieldsApply',candidateId:'metadata-cli-trusted',decisions:[{fieldName:'pages',choice:'candidate'}],candidateTrust:'trusted'},calls));
 if(current.pages!=='Trusted pages'||!rustEqual(await readback.provenance(store,fixture.FIELDS,'pages'),['crossref','candidate-reference',true]))throw new Error('FieldsApply lost trusted confirmation');
 const alternative={...draftFromItem(current),itemType:'unsupported-but-unselected',title:' Selected title ',pages:'Unselected alternative pages'};await fixture.candidate(store,'metadata-cli-current',fixture.FIELDS,Buffer.from(CatalogDraftSerde.encode(alternative)).toString('utf8'),false);
 const selected=item(await apply(store,service,key,note,{kind:'fieldsApply',candidateId:'metadata-cli-current',decisions:[{fieldName:'title',choice:'candidate'},{fieldName:'itemType',choice:'current'},{fieldName:'pages',choice:'current'}],candidateTrust:'reviewable'},calls));
 if(selected.itemType!=='journalArticle'||selected.title!=='Selected title'||selected.pages!=='Trusted pages'||!rustEqual(await readback.provenance(store,fixture.FIELDS,'itemType'),['user',null,true])||!rustEqual(await readback.provenance(store,fixture.FIELDS,'pages'),['crossref','candidate-reference',true]))throw new Error('Current choice validated an unselected invalid candidate or lost fallback provenance');
 return{inputOrder:['volume','issue'],reviewableTrustedCurrent:true,unselectedInvalidItemTypeAccepted:true};
}
