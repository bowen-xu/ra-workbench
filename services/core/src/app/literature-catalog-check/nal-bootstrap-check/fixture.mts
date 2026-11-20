import {withFirstBlockContent} from '../note-fixture.mts';
// Original nal_bootstrap_check/fixture.rs: real SQL/Note/outbox observations.
import type {AppStore} from '../../../storage/index.mts';
import {deferredTransaction} from '../../../notes/transaction.mts';
import * as notes from '../../../notes/index.mts';
import {NoteDocumentSerde} from '@research-assistant/workbench-backend-sdk/note-document';
import {encodeJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export const PLACEHOLDER='bootstrap-obsolete',REPAIR='bootstrap-repair',BAD='bootstrap-invalid-fact',EXPLANATION='从旧集合关系迁移。反向显示：related-field；有向：false。';
const json=(value:JsonValue):string=>Buffer.from(encodeJsonValue(value)).toString('utf8');
export async function seed(store:AppStore):Promise<[string,BigUint64Array]>{
  const db=await store.connection();try{const note=await deferredTransaction(db.raw,async tx=>{
    for(const[id,text,normalized]of [['bootstrap-obsolete-term','related-field','related-field'],['bootstrap-endpoint-term','Synthetic original endpoint','synthetic original endpoint'],['bootstrap-existing-term','Synthetic collection A','synthetic collection a']])await tx.run("insert into terms(id,text,normalized_text,language,provenance_kind,revision,created_at,updated_at)\n            values(?1,?2,?3,'','human_original',1,'1999-01-02T03:04:05.000Z','2000-02-03T04:05:06.000Z')",[id,text,normalized]);
    for(const[id,label,explanation,term]of [[PLACEHOLDER,'related-field',EXPLANATION,'bootstrap-obsolete-term'],['bootstrap-endpoint','Synthetic original endpoint','Synthetic original explanation','bootstrap-endpoint-term']]){
      await tx.run("insert into concepts(id,label,explanation,created_at,updated_at)\n            values(?1,?2,?3,'2001-01-01T00:00:00.000Z','2002-01-01T00:00:00.000Z')",[id,label,explanation]);
      await tx.run("insert into concept_terms(concept_id,term_id,relation_kind,created_at)\n            values(?1,?2,'preferred','2001-01-01T00:00:00.000Z')",[id,term]);
    }
    await tx.run("insert into concept_search(concept_id,terms,label,explanation,qualifiers)\n        values(?1,'related-field','related-field',?2,'')",[PLACEHOLDER,EXPLANATION]);
    await tx.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at)\n        values('bootstrap-paper','journalArticle','Synthetic bootstrap paper','2026-01-01','2026-01-01');\n        insert into collections(id,name,description,concept_id)\n        values('bootstrap-collection-a','Synthetic collection A','Synthetic original description','bootstrap-obsolete'),\n        ('bootstrap-collection-b','Synthetic collection B','Synthetic second description',null);\n        insert into collection_relation_types(id,name,inverse_name,directed,built_in)\n        values('bootstrap-symmetric','Synthetic symmetric relation','Synthetic symmetric relation',0,0);\n        insert into collection_relations(id,source_id,target_id,type_id)\n        values('bootstrap-pair','bootstrap-collection-a','bootstrap-collection-b','bootstrap-symmetric'),\n        ('bootstrap-subfield','bootstrap-collection-b','bootstrap-collection-a','sub-field');\n        insert into collection_memberships(item_id,collection_id)\n        values('bootstrap-paper','bootstrap-collection-a'),('bootstrap-paper','bootstrap-collection-b');\n        insert into item_relation_assignments(item_id,relation_id) values('bootstrap-paper','bootstrap-pair');");
    const endpoint=json({kind:'concept',id:'bootstrap-endpoint'});
    await tx.run("insert into nal_statements(id,subject,predicate,origin) values(?1,?2,?2,'legacy')",[REPAIR,endpoint]);
    await tx.run("insert into nal_statements(id,subject,predicate,origin) values(?1,?2,?3,'human')",[BAD,json({kind:'variable',name:'not-a-fact'}),endpoint]);
    const note=await notes.createPageWithPaperIn(tx,{title:'Synthetic bootstrap Core note',parentPageId:null,parentBlockPosition:null},null,null),document=withFirstBlockContent(await notes.loadDocumentValue(tx,note),{kind:'inline',items:[{type:'text',text:'Synthetic preserved bootstrap Core body',styles:[]}]});await notes.saveDocumentIn(tx,{document,expectedRevision:0n,saveReason:'manual'});
    for(const[id,statement]of [['bootstrap-repair-note',REPAIR],['bootstrap-bad-note',BAD]])await tx.run('insert into nal_annotations(id,statement_id,note_page_id) values(?1,?2,?3)',[id,statement,note]);
    const changed=await tx.run("update ai_provider_settings set enabled=1,region='cn-beijing',model_id='text-embedding-v4'\n        where provider_id='qwen-embedding'",[]);if(changed.changes!==1&&changed.changes!==1n)throw new Error('synthetic embedding settings missing');return note;
  });
  const attempts=new BigUint64Array(new SharedArrayBuffer(8));
  await db.raw.createScalarFunction('observe_bootstrap_cli_queue',0,{utf8:true},()=>{Atomics.add(attempts,0,1n);return 0n;});
  await db.raw.exec('create temp trigger observe_bootstrap_cli_queue_insert after insert on embedding_outbox_jobs\n        begin select observe_bootstrap_cli_queue();end;');return[note,attempts];
  }finally{await db.close();}
}
export async function note(store:AppStore,id:string):Promise<JsonValue>{const db=await store.connection();try{return decodeJsonValue(NoteDocumentSerde.encode(await notes.loadDocumentValue(db.raw,id)));}finally{await db.close();}}
