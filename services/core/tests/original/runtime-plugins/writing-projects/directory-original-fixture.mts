/** All seven original tests/directories.rs helpers, shared by the original adjacent directory-read case. */
import type {DirectoryCall} from '../../../../src/runtime-plugins/writing-projects/files/directories.mts';
import {Fixture, withDb, fs, join} from './foundation-original-fixture.mts'; import {read, type AppStore} from './files-session-original-fixture.mts';
export function directory(f: Fixture, owner: AppStore, call: DirectoryCall) {return read(f, owner.clone(), f.active, {kind: 'Directory', call});}
export function rename(id: string, from: string, to: string): DirectoryCall {return {kind: 'Change', request: {kind: 'rename', manuscriptId: id, fromPath: from, toPath: to}};}
export function deleteDirectory(id: string, path: string): DirectoryCall {return {kind: 'Change', request: {kind: 'delete', manuscriptId: id, relativePath: path}};}
export function source(owner: AppStore, id: string): string {return join(owner.manuscriptDirectory(), id, 'source');}
export function session(f: Fixture, open: string, active: string, cursor: string): Promise<unknown> {return withDb(f, db => db.run(`insert into writing_sessions(manuscript_id,open_paths_json,active_path,cursor_state_json,layout_state_json,updated_at) values(?1,?2,?3,?4,'{"preview":false}','old')`, [f.active, open, active, cursor]));}
export function draft(f: Fixture, path: string): Promise<unknown> {return withDb(f, db => db.run('insert into manuscript_recovery_drafts values(?1,?2,?3,\'unsaved\',\'old\')', [f.active, path, 'a'.repeat(64)]));}
export async function staged(owner: AppStore, id: string): Promise<string[]> {const root = join(owner.manuscriptDirectory(), id); return (await fs.readdir(root)).filter(name => name.startsWith('.writing-delete-')).map(name => join(root, name));}
