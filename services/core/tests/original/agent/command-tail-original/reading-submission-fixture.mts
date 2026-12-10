/** Minimal fixture helpers retained for conversation-binding & rollback-status tests. */
import {type Connection} from '../context-session-original/fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {fixedUuid as uuid} from '../../serde-value.mts';
import {KIND, seedSourceItem} from '../../../contracts/reading-scope-fixture.mts';
export {uuid};
export async function populateDatabase(db: Connection) {
  await migrate(db);
  await seedSourceItem(db, 'source');
  await db.run("insert into agent_conversations(id,title) values(?1,'Reading')", [uuid(1n)]);
  await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [uuid(1n), KIND, 'source']);
  return db;
}
