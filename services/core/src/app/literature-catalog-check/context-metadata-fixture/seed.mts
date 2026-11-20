import {withFirstBlockContent} from '../note-fixture.mts';
// Original context_metadata_fixture/seed.rs. Actual Native catalog + Core writers.
import {randomUUID} from 'node:crypto';
import type {AppStore} from '../../../storage/index.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import {CatalogDraftSerde} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {CatalogItemSerde} from '@research-assistant/workbench-backend-sdk/catalog';
import {NoteDocumentSerde} from '@research-assistant/workbench-backend-sdk/note-document';
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import {ResourceOperationErrorSerde,type ResourceOperationError} from '../../../runtime-plugins/literature-hbs/operation.mts';
import {encodeJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import * as notes from '../../../notes/index.mts';
import {deferredTransaction} from '../../../notes/transaction.mts';
import * as resources from '../../../structured-resources/index.mts';
import {ResourceSerde} from '../../../structured-resources/model.mts';
const TITLE='L09 metadata fixture_marker Ω';
const NOTE_BODY='Core reading Note fixture_marker Ω, seeded synthetic business content.';
export async function prepare(store:AppStore,service:LiteratureTraceService,key:string):Promise<Record<string,JsonValue>>{
  if(store.paperMetadataSource()||store.paperReadingSource()||store.generationPolicySource())throw new Error('context metadata fixture unexpectedly has a static domain source');
  const before=await emptyAgentAndBinaryState(store),draft=CatalogDraftSerde.decode(encodeJsonValue({id:null,itemType:'journalArticle',title:TITLE,issuedYear:2026n,abstractText:'Explicit synthetic metadata for ordinary context reads.',url:'https://example.invalid/context-fixture',language:'zh',creators:[{familyName:'Synthetic',givenName:'Researcher Ω',literalName:'',role:'author'}],tags:[]}));
  const paper=await service.saveCatalog(store.sharedAgentConnection(),key,draft),paperId=normalizeUuid(paper.id),noteId=randomUUID();
  let note:JsonValue,portrait:Awaited<ReturnType<typeof resources.get>>;
  const db=await store.connection();try{
    await deferredTransaction(db.raw,async tx=>{
      await notes.createPageWithPaperIn(tx,{title:'L09 Core reading Note',parentPageId:null,parentBlockPosition:null},paperId,noteId);
      const document=withFirstBlockContent(await notes.loadDocumentValue(tx,noteId),{kind:'inline',items:[{type:'text',text:NOTE_BODY,styles:[]}]});
      await notes.saveDocumentIn(tx,{document,expectedRevision:0n,saveReason:'manual'});
    });
    note=decodeJsonValue(NoteDocumentSerde.encode(await notes.loadDocumentValue(db.raw,noteId)));
    const found=(await resources.ensurePaperResources(db.raw,paperId)).find(resource=>resource.kind==='portrait');if(!found)throw new Error('Core portrait resource was not created');portrait=found;
  }finally{await db.close();}
  const content:JsonValue={kind:'paper_portrait_v1',schemaVersion:1n,coverage:'Seeded synthetic business portrait fixture_marker Ω; no scientific conclusion is asserted.',claims:[{id:'claim_genre',dimension:'genre',label:'不确定',description:'Synthetic uncertain genre.',certainty:'uncertain',evidence:[]},{id:'claim_mode',dimension:'mode',label:'不确定',description:'Synthetic uncertain mode.',certainty:'uncertain',evidence:[]},{id:'claim_paradigm',dimension:'paradigm',label:'不确定',description:'Synthetic uncertain paradigm.',certainty:'uncertain',evidence:[]}],template:[{id:'fixture_question',title:'Synthetic question',question:'What is available in this synthetic source?',claimIds:['claim_genre']}]};
  const request=`context-metadata-fixture-${randomUUID()}`;
  let written;try{written=await service.writeResource(store.clone(),{resourceId:portrait.id,expectedRevision:portrait.revision,content:Buffer.from(encodeJsonValue(content)).toString('utf8'),requestId:request,conversationId:null,expectedDraftRevision:null,sourceSnapshotId:null,submissionId:null,editorKind:'human'});}catch(cause){const failure=cause as ResourceOperationError;let message;try{message=Buffer.from(ResourceOperationErrorSerde.encode(failure)).toString('utf8');}catch{message=failure.message;}throw new Error(message);}
  if(written.status!=='applied'||written.errors.length!==0||!rustEqual(written.resource.content,{some:content}))throw new Error('synthetic portrait was not applied by the original structured writer');
  const after=await emptyAgentAndBinaryState(store),read=await store.connection();try{
    const row=await read.raw.get("select exists(select 1 from note_links where source_page_id=?1 and source_block_id is null and target_kind='paper' and target_id=?2 and relation_type='derived_from') as linked",[noteId,paperId]);
    const noteAfter=decodeJsonValue(NoteDocumentSerde.encode(await notes.loadDocumentValue(read.raw,noteId))),portraitAfter=await resources.get(read.raw,portrait.id);
    if(row?.linked!==1n&&!Boolean(row?.linked)||!rustEqual(noteAfter,note)||!Buffer.from(encodeJsonValue(note)).toString('utf8').includes(NOTE_BODY)||!rustEqual(portraitAfter.content,{some:content}))throw new Error('prepared business identity or read-back content differs');
    return{seededBusinessFixture:true,paperId,paperTitle:TITLE,paper:decodeJsonValue(CatalogItemSerde.encode(paper)),noteId,noteDocument:note,portraitId:portrait.id,portrait:decodeJsonValue(ResourceSerde.encode(portraitAfter)),query:'fixture_marker',agentAndBinaryBefore:before,agentAndBinaryAfter:after,preparationOwners:{catalog:'original selected Native catalog save',note:'Core UUID create/load/save with paper link',portrait:'Core ensure and original human structured writer; seeded content'},expectedGuiScope:'Authorize metadata, paper Note and current portrait only; start the real ordinary Agent session through the UI.'};
  }finally{await read.close();}
}
async function emptyAgentAndBinaryState(store:AppStore):Promise<Record<string,JsonValue>>{
  const db=await store.connection(),values:Record<string,JsonValue>={};try{for(const table of ['agent_conversations','agent_submissions','agent_items','agent_context_configurations','agent_text_read_scopes','docling_parse_runs','paper_context_snapshots','attachments','content_objects']){const row=await db.raw.get(`select count(*) as count from ${table}`),count=row?.count;if(count!==0n&&count!==0)throw new Error(`fresh business preparation unexpectedly contains ${table} rows`);values[table]=typeof count==='bigint'?count:BigInt(count);}}finally{await db.close();}return values;
}
