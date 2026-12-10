/** Minimal fixture helpers retained for conversation-binding & rollback-status tests. */
import {type Connection} from '../context-session-original/fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {fixedUuid as uuid} from '../../serde-value.mts';
export {uuid};
export async function populateDatabase(db: Connection) {
  await migrate(db);
  await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at)\n         values('paper','journalArticle','Fixture','now','now')");
  await db.run("insert into agent_conversations(id,title) values(?1,'Reading')", [uuid(1n)]);
  await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id)\n         values(?1,'paper','paper')", [uuid(1n)]);
  return db;
}
