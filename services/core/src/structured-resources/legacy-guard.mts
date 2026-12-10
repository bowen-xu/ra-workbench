// Original legacy_guard.rs. Metadata-only gates prevent new content from bypassing deployed legacy import.
import type {Connection} from '../storage/connection.mts';
import {Error} from './index.mts';
import {required, execute, boolean} from './sql-values.mts';
import {SQL} from './original-sql.mts';
function imported(db: Connection, key: string): Promise<boolean> {return required(db, SQL['legacy.rs']![0]!, [key], row => boolean(row, 0));}
async function mark(db: Connection, key: string): Promise<void> {await execute(db, SQL['legacy.rs']![1]!, [key]);}
export function hasLegacyData(db: Connection, paper: string): Promise<boolean> {return required(db, SQL['legacy_guard.rs']![0]!, [paper], row => boolean(row, 0));}
export async function requireLegacyImported(db: Connection, paper: string): Promise<void> {if (!await imported(db, `paper:${paper}`) && await hasLegacyData(db, paper)) throw new Error('LegacyImportRequired');}
export async function markNoLegacy(db: Connection, paper: string): Promise<void> {await requireLegacyImported(db, paper); await mark(db, `paper:${paper}`);}
