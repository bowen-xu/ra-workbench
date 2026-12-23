// Domain-neutral user personal dictionary persisted in Core SQLite (`user_dictionary_words`).
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {AppStore} from './storage/app-store.mts';
import type {Connection} from './storage/connection.mts';

export interface UserDictionaryEntry {
  readonly word: string;
  readonly normalized: string;
  readonly createdAt: string;
}

export const UserDictionaryEntrySerde = defineSerde<UserDictionaryEntry>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    word: {shape: {kind: 'string'}},
    normalized: {shape: {kind: 'string'}},
    createdAt: {shape: {kind: 'string'}},
  },
});

const MAX_WORD_LENGTH = 100;

export function normalizeUserDictionaryWord(raw: string): {readonly display: string; readonly normalized: string} {
  if (typeof raw !== 'string') throw '无效的词条输入';
  const display = raw
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–]/g, '-')
    .trim()
    .replace(/\s+/g, ' ');
  if (!display || display.length > MAX_WORD_LENGTH || /[\u0000-\u001f\u007f]/u.test(display)) {
    throw '词条长度或格式无效';
  }
  return {display, normalized: display.toLowerCase()};
}

interface UserDictionaryRow {
  readonly word_normalized: string;
  readonly word_display: string;
  readonly created_at: string;
}

function toEntry(row: UserDictionaryRow): UserDictionaryEntry {
  return {
    word: row.word_display,
    normalized: row.word_normalized,
    createdAt: row.created_at,
  };
}

export async function listUserDictionaryWordsIn(db: Connection): Promise<readonly UserDictionaryEntry[]> {
  const rows = await db.all<UserDictionaryRow>(
    'SELECT word_normalized, word_display, created_at FROM user_dictionary_words ORDER BY word_normalized ASC',
  );
  return rows.map(toEntry);
}

export async function listUserDictionaryWords(store: AppStore): Promise<readonly UserDictionaryEntry[]> {
  await using guard = await store.connection();
  return listUserDictionaryWordsIn(guard.raw);
}

export async function addUserDictionaryWordIn(db: Connection, word: string): Promise<UserDictionaryEntry> {
  const {display, normalized} = normalizeUserDictionaryWord(word);
  await db.run(
    `INSERT INTO user_dictionary_words(word_normalized, word_display, created_at)
     VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(word_normalized) DO UPDATE SET word_display = excluded.word_display`,
    [normalized, display],
  );
  const row = await db.get<UserDictionaryRow>(
    'SELECT word_normalized, word_display, created_at FROM user_dictionary_words WHERE word_normalized = ?1',
    [normalized],
  );
  if (!row) throw '无法保存个人词典词条';
  return toEntry(row);
}

export async function addUserDictionaryWord(store: AppStore, word: string): Promise<UserDictionaryEntry> {
  await using guard = await store.connection();
  return addUserDictionaryWordIn(guard.raw, word);
}

export async function removeUserDictionaryWordIn(db: Connection, word: string): Promise<boolean> {
  const {normalized} = normalizeUserDictionaryWord(word);
  const existing = await db.get<{readonly word_normalized: string}>(
    'SELECT word_normalized FROM user_dictionary_words WHERE word_normalized = ?1',
    [normalized],
  );
  if (!existing) return false;
  await db.run('DELETE FROM user_dictionary_words WHERE word_normalized = ?1', [normalized]);
  return true;
}

export async function removeUserDictionaryWord(store: AppStore, word: string): Promise<boolean> {
  await using guard = await store.connection();
  return removeUserDictionaryWordIn(guard.raw, word);
}
