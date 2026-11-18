import {expect, it} from 'vitest';
import sqlite3 from '@appthreat/sqlite3';
import {TEXT_SQL} from '../../../../src/agent/text-tools/original-sql.mts';

it('repair_original_child_subtree_query_retains_active_descendants_and_exact_current_parent', async () => {
  const db = await sqlite3.open(':memory:');
  try {
    await db.exec('create table note_pages(id text primary key,parent_page_id text,status text)');
    for (const [id, parent, status] of [['root', null, 'active'], ['child', 'root', 'active'], ['grandchild', 'child', 'active'], ['trashed', 'root', 'trashed'], ['foreign', null, 'active']]) {
      await db.run('insert into note_pages values(?1,?2,?3)', [id ?? null, parent ?? null, status ?? null]);
    }
    const [subtree, parent] = TEXT_SQL['note/effects.rs:expand'];
    expect(new Set((await db.all(subtree, ['root'])).map(row => row.id))).toEqual(new Set(['root', 'child', 'grandchild']));
    expect(await db.get(parent, ['child'])).toEqual({parent_page_id: 'root'});
    expect(await db.get(parent, ['trashed'])).toBeUndefined();
  } finally {await db.close();}
});
it('repair_original_legacy_hbs_checkpoint_query_uses_latest_exact_conversation_proposal', async () => {
  const db = await sqlite3.open(':memory:');
  try {
    await db.exec('create table agent_note_patch_snapshots(conversation_id text,proposal_id text,generation integer,notes_json text)');
    for (const [conversation, proposal, generation, notes] of [['conversation', 'proposal', 1, 'old'], ['conversation', 'proposal', 2, 'latest'], ['foreign', 'proposal', 3, 'foreign'], ['conversation', 'other', 4, 'other']]) {
      await db.run('insert into agent_note_patch_snapshots values(?1,?2,?3,?4)', [conversation ?? null, proposal ?? null, generation ?? null, notes ?? null]);
    }
    const query = TEXT_SQL['note_review/hbs.rs:legacy_hbs_checkpoint'][0];
    expect(await db.get(query, ['conversation', 'proposal'])).toEqual({notes_json: 'latest'});
    expect(await db.get(query, ['conversation', 'missing'])).toBeUndefined();
  } finally {await db.close();}
});
