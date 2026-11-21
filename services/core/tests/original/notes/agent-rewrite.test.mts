import {copyDto} from '../serde-value.mts';
// All four original notes/agent_rewrite/tests.rs assertions; source-only port.
import assert from 'node:assert/strict';
import{test}from'node:test';
import{randomUUID}from'node:crypto';
import{preview}from'../../../src/notes/agent-rewrite.mts';
import{inline,block,source,edit,object,array}from'./agent-rewrite-fixture.mts';
test('previews_nested_blocks_without_changing_evidence_structure_or_assets',()=>{
  const parent=block('parent');parent.children=[block('nested'),
    {id:'asset',type:'image',props:{},content:{kind:'asset',assetId:'a'.repeat(64),displayName:'image.png',mimeType:'image/png',caption:'Evidence'},children:[]},
    {id:'future',type:'unsupported',props:{},content:{kind:'unsupported',originalType:'future',rawJson:'{"retain":true}'},children:[]}];
  const evidence=source([parent],'parent'),original=structuredClone(evidence),result=preview(evidence,[edit('nested'),edit('parent')]);
  assert.equal(result.length,2);assert.deepEqual(result[0]!.before,inline('Original'));assert.deepEqual(result[0]!.after,inline('Revised 中文 📝'));assert.deepEqual(evidence,original);
  for(const id of['outside','asset','future'])assert.throws(()=>preview(evidence,[edit(id)]));
});
test('keeps_reference_multiplicity_but_allows_rewording_and_reordering',()=>{
  const mention={type:'mention',targetKind:'paper',targetId:'paper-1',labelSnapshot:'Paper',content:[{type:'text',text:'Paper',styles:['bold','italic'],textColor:'blue'}]},link={type:'link',href:'https://example.org/evidence',content:[{type:'text',text:'Evidence',styles:[]}]};
  const original=block('text');original.content.items=[mention,link,mention];const evidence=source([original],null),change=edit('text'),renamed=structuredClone(mention);renamed.labelSnapshot='Reworded title';
  object(change.content).items=[link,renamed,mention];assert.doesNotThrow(()=>preview(evidence,[change]));
  for(const items of[[mention,link],[mention,mention,mention,link],[mention,mention,{type:'link',href:'https://example.org/other',content:[]}]]){const invalid=edit('text');object(invalid.content).items=items;assert.throws(()=>preview(evidence,[invalid]));}
});
test('refuses_lossy_unknown_fields_invalid_content_and_duplicate_or_empty_operations',()=>{
  const evidence=source([block('text')],null);assert.throws(()=>preview(evidence,[]));assert.throws(()=>preview(evidence,[edit('text'),edit('text')]));assert.throws(()=>preview(evidence,Array.from({length:33},()=>edit('text'))));
  for(const content of[inline('Original'),{kind:'inline',items:[],future:true},{kind:'inline',items:[{type:'text',text:'x',styles:[],future:true}]},{kind:'inline',items:[{type:'text',text:'x',styles:['unknown']}]},{kind:'inline',items:[{type:'link',href:'javascript:alert(1)',content:[]}]}])assert.throws(()=>preview(evidence,[{blockId:'text',content}]));
  const unknown=block('text');unknown.future=true;assert.throws(()=>preview(source([unknown],null),[edit('text')]));
  const nested=block('text');object(array(object(nested.content).items)[0]).future=true;assert.throws(()=>preview(source([nested],null),[edit('text')]));
});
test('rejects_corrupted_identity_and_selection_even_if_the_body_hash_is_recomputed',()=>{
  const valid=source([block('text')],'text');let corrupt=copyDto(valid);corrupt.text+=' ';assert.throws(()=>preview(corrupt,[edit('text')]));
  corrupt=structuredClone(valid);corrupt.resourceId=randomUUID();assert.throws(()=>preview(corrupt,[edit('text')]));
  corrupt=structuredClone(valid);corrupt.sourceId+='0';assert.throws(()=>preview(corrupt,[edit('text')]));
  corrupt=structuredClone(valid);corrupt.kind='manuscript';assert.throws(()=>preview(corrupt,[edit('text')]));
  corrupt=structuredClone(valid);corrupt.anchor='{}';assert.throws(()=>preview(corrupt,[edit('text')]));
  assert.throws(()=>preview(source([block('text'),block('outside')],'text'),[edit('outside')]));assert.throws(()=>preview(source([block('text'),block('text')],null),[edit('text')]));
});
