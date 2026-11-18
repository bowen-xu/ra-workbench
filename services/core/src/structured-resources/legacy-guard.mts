// Original legacy_guard.rs. Metadata-only gates prevent new content from bypassing deployed legacy import.
import type {Connection} from '../storage/connection.mts';
import {Error} from './index.mts';
import {imported, mark} from './legacy.mts';
import {required, boolean} from './sql-values.mts';
import {SQL} from './original-sql.mts';
export function hasLegacyData(db: Connection, paper: string): Promise<boolean> {return required(db, SQL['legacy_guard.rs']![0]!, [paper], row => boolean(row, 0));}
export async function requireLegacyImported(db: Connection, paper: string): Promise<void> {if (!await imported(db, `paper:${paper}`) && await hasLegacyData(db, paper)) throw new Error('LegacyImportRequired');}
export async function requireUntouched(db: Connection, paper: string): Promise<void> {if (await hasLegacyData(db, paper) && await required(db, SQL['legacy_guard.rs']![1]!, [paper], row => boolean(row, 0))) throw new Error('LegacyImportConflict');}
export async function markNoLegacy(db: Connection, paper: string): Promise<void> {await requireLegacyImported(db, paper); await mark(db, `paper:${paper}`);}
