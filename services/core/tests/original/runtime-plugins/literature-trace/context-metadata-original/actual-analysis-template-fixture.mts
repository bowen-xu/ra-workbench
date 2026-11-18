/** Complete original analysis_template.rs::adopted helper. */
import type {AppStore} from '../../../../../src/storage/app-store.mts';
import type {PaperTemplateRef} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import * as resources from '../../../../../src/structured-resources.mts';
import * as hbs from '../../../hbs-storage/test-sources.mts';
import {withDb} from './data.mts';
export const json=(value:JsonValue)=>Buffer.from(encodeJsonValue(value)).toString('utf8');
export function adopted(store:AppStore):Promise<PaperTemplateRef>{return withDb(store,async db=>{let template=await resources.createTemplate(db,'Extraction template','analysis-template-create',null);template=(await hbs.write(db,{resourceId:template.id,expectedRevision:template.revision,content:json({kind:'reading_template_v1',schemaVersion:1,name:'Extraction template',fields:[{id:'question',title:'问题',question:'研究什么？'}]}),requestId:'analysis-template-write',conversationId:null,expectedDraftRevision:null,sourceSnapshotId:null,submissionId:null,editorKind:'human'})).resource;const reading=await resources.findByPaper(db,'paper','structuredReading');await hbs.adopt(db,{paperId:'paper',templateId:template.id,templateRevision:template.revision,expectedRevision:reading.revision,confirmed:true,requestId:'analysis-template-adopt'});return{kind:'resource',templateResourceId:template.id,templateResourceRevision:template.revision};});}
export function write(resource:resources.Resource,content:JsonValue,request:string):resources.WriteDraft{return{resourceId:resource.id,expectedRevision:resource.revision,content:json(content),requestId:request,conversationId:null,expectedDraftRevision:null,sourceSnapshotId:null,submissionId:null,editorKind:'human'};}
