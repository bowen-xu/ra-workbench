/** Original fixed public SQL resources, not private plugin policy. */
export const statements:Readonly<Record<string,string>>={
  "project-bibliography-linked-entry.v1.sql": "select citation_key,imported_draft_json from manuscript_bibliography_entries where manuscript_id=?1 and id=?2\n",
  "project-bibliography-link-entry.v1.sql": "update manuscript_bibliography_entries set literature_item_id=?3,library_snapshot_json=?4,bibtex_entry=?5 where manuscript_id=?1 and id=?2\n"
};
import assert from'node:assert/strict';
import {createHash}from'node:crypto';
import type {TestContext}from'node:test';
import type {JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import {fixture as runtimeFixture,extraStatements}from'./bibliography-read-runtime-fixture.mts';
import {statements as baseStatements}from'./bibliography-row-rekey-fixture.mts';
import {Sql}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {ASSETS}from'../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
export async function fixture(t:TestContext,metadata='{}'){
  const f=await runtimeFixture(t);for(const [name,text]of Object.entries(statements)){const asset=ASSETS.find(([id])=>id===name);assert.ok(asset,name);assert.equal(createHash('sha256').update(text).digest('hex'),asset[1]);}
  const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries({...baseStatements,...extraStatements,...statements})),null]);assert.ok(sql instanceof Sql);Object.defineProperty(f.runtime,'sql',{value:sql});
  await f.seed(metadata);const live:JsonValue={id:'live-library',count:9007199254740993n};Object.assign(f.runtime,{async libraryItem(){return live;}});
  const templates:(string|null)[]=[];f.setDecide(input=>{assert.equal(input.kind,'bibliographyAdoption');if(input.kind!=='bibliographyAdoption'||input.input.kind!=='fromLibrary')throw new Error('unexpected fixture decision');templates.push(input.input.template);assert.equal(input.input.key,'a');return {kind:'bibliographyAdoption',decision:{kind:'canonicalEntry',text:'@article{a,title={Changed}}'}};});
  return {...f,templates};
}
