import {copyDto} from '../serde-value.mts';
// All five original notes/agent_rewrite/candidate/tests.rs cases, c54f796.
import assert from'node:assert/strict';
import{test}from'node:test';
import{randomUUID}from'node:crypto';
import{writeShape}from'@research-assistant/workbench-backend-sdk/serde';
import{NoteDocumentBlockSerde}from'../../../src/notes/model.mts';
import{candidate,preview,type InlineRewrite}from'../../../src/notes/agent-rewrite.mts';
import{inline,block,source,edit,object,array,json,raw,hash,type ObjectValue}from'./agent-rewrite-fixture.mts';
test('selected_rewrite_preserves_the_whole_page_and_all_unselected_structures',()=>{
  const selected=block('selected');selected.children=[block('nested')];const blocks=[block('before'),selected,block('after'),
    {id:'child',type:'childPage',props:{},content:{kind:'reference',targetKind:'note_page',targetId:'child-page',labelSnapshot:'Child',quoteSnapshot:''},children:[]},
    {id:'asset',type:'image',props:{},content:{kind:'asset',assetId:'a'.repeat(64),displayName:'img.png',mimeType:'image/png',caption:'Keep'},children:[]},
    {id:'future',type:'unsupported',props:{},content:{kind:'unsupported',originalType:'future',rawJson:'{"retain":true}'},children:[]}];
  const evidence=source([blocks[1]!],'selected'),full=source(structuredClone(blocks),null),originalEvidence=structuredClone(evidence),originalFull=structuredClone(full),result=candidate(evidence,full,[edit('nested'),edit('selected')]);
  const expected=structuredClone(blocks);object(expected[1]).content=inline('Revised 中文 📝');object(array(object(expected[1]).children)[0]).content=inline('Revised 中文 📝');
  assert.deepEqual(result.blocks.map(value=>writeShape(NoteDocumentBlockSerde.shape,value)),expected);assert.deepEqual(evidence,originalEvidence);assert.deepEqual(full,originalFull);
  assert.throws(()=>candidate(evidence,full,[edit('before')]));assert.throws(()=>candidate(evidence,evidence,[edit('selected')]));
});
test('unchanged_revision_never_masks_changes_to_selected_text_props_or_children',()=>{
  const blocks=[block('selected'),block('other')],evidence=source([blocks[0]!],'selected');
  for(const change of['content','props','type','children','id']){
    const changed=structuredClone(blocks),first=changed[0]!;
    switch(change){case'content':first.content=inline('User changed this');break;case'props':first.props={alignment:'right'};break;case'type':first.type='quote';break;case'children':first.children=[block('new-child')];break;case'id':first.id='replacement';break;}
    assert.throws(()=>candidate(evidence,source(changed,null),[edit('selected')]),change);
  }
});
test('full_page_sources_do_not_ignore_unselected_sibling_changes',()=>{
  const original=source([block('selected'),block('other')],null),changed=raw(original.text);object(array(changed.blocks)[1]).content=inline('User changed other block');
  const current=source(array(changed.blocks),null);assert.throws(()=>candidate(original,current,[edit('selected')]));const result=candidate(original,original,[edit('selected')]);assert.deepEqual(result.blocks[1]!.content,inline('Original'));
});
test('whole_page_limits_apply_after_a_valid_small_selection_rewrite',()=>{
  const evidence=source([block('selected')],'selected'),blocks=[block('selected')];for(let i=0;i<4;i++){const sibling=block(`large-${i}`);sibling.content=inline('x'.repeat(1_999_000));blocks.push(sibling);}
  const full=source(blocks,null),replacement:InlineRewrite={blockId:'selected',content:inline('y'.repeat(400_000))};
  assert.doesNotThrow(()=>preview(evidence,[{blockId:replacement.blockId,content:structuredClone(replacement.content)}]));assert.throws(()=>candidate(evidence,full,[replacement]));assert.doesNotThrow(()=>candidate(evidence,full,[edit('selected')]));
});
test('valid_but_different_page_title_or_revision_is_not_a_rebase',()=>{
  const original=source([block('selected')],null);
  for(const field of['pageId','title','pageRevision']){
    const current=copyDto(original),value=raw(current.text);value[field]=field==='pageId'?randomUUID():field==='title'?'New title':5n;current.text=json(value);
    assert.ok(typeof value.pageId==='string');current.resourceId=value.pageId;current.revision=`revision:${value.pageRevision}:sha256:${hash(current.text)}`;
    current.sourceId=`note:${hash(json([current.resourceId,null]))}`;current.anchor=json({schemaVersion:1n,pageId:current.resourceId,pageRevision:value.pageRevision!,blockId:null});
    assert.doesNotThrow(()=>preview(current,[edit('selected')]));assert.throws(()=>candidate(original,current,[edit('selected')]),field);
  }
});
