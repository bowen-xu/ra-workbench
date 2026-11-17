// Original migration-test helpers. Databases contain synthetic data only.
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Connection} from '../../services/core/src/storage/connection.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-data-upgrades/',import.meta.url));
export async function upgradeFilename(name='upgrade.sqlite3'): Promise<string>{await mkdir(root,{recursive:true});return path.join(await mkdtemp(path.join(root,'case-')),name);}
export async function migrationHashes(db: Connection,through=232): Promise<readonly unknown[]>{return db.all('select version,sha256 from migration_checksums where version<=?1 order by version',through);}
export async function jsonRows(db: Connection,queries: readonly string[]): Promise<string[]>{const result: string[]=[];for(const sql of queries)for(const row of await db.all(sql))result.push(String(Object.values(row)[0]));return result;}
