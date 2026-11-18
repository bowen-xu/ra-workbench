/** Original mixed_display_definitions_follow_each_selected_field_snapshot, full actual DB fixture. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {formal} from '../../../src/structured-resources/legacy/template-import.mts';
import type {Candidate} from '../../../src/structured-resources/legacy.mts';
import type {LegacyPresentation} from '../../../src/structured-resources/model.mts';
import {migratedConnection} from '../notes/document-save-fixture.mts';
import {object, array} from '../platform/service-original-fixture.mts';
test('mixed_display_definitions_follow_each_selected_field_snapshot', async t => {
  const db = await migratedConnection(t); await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Test','now','now')", []);
  const candidates: Candidate[] = [['a', 'A问题', 'A设计'], ['b', 'B问题', 'B设计']].map(([id, question, design]) => ({id: id!, kind: 'paper_overview_unit_v1', payload: {paperTemplate: {fields: [{id: 'question', title: question!, question: '研究的问题', claimIds: []}, {id: 'design', title: design!, question: '设计内容', claimIds: []}]}}, state: 'unreviewed', bundle: id!}));
  const selection: LegacyPresentation = {fields: [{candidateId: 'b', fieldId: 'design'}, {candidateId: 'a', fieldId: 'question'}], hiddenUnitIds: []};
  const imported = await formal(db, 'paper', candidates, selection, null); assert.ok(imported?.content); const fields = array(object(imported.content.some).fields!);
  assert.equal(object(fields[0]!).id, 'design'); assert.equal(object(fields[0]!).title, 'B设计'); assert.equal(object(fields[1]!).title, 'A问题');
});
