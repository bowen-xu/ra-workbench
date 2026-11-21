// Own the original test SQL/log pairs through teardown and cold reopen.
import {after,type TestContext} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {openFixtureConnection,openNoteDatabase,openNoteStore,closeFixtureRoot,retainService as retain} from '../note-submission-original/sql-fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {WorkerConnection} from '../../../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../../../src/app/sqlite-library-resource.mts';
const roots=new Map<string,{readonly path:string}>();
function root(path:string){let value=roots.get(path);if(value===undefined){value={path};roots.set(path,value);}return value;}
export function temporary(t:TestContext):string{const path=mkdtempSync(join(tmpdir(),'original-command-tail-'));t.after(async()=>{await closeFixtureRoot(root(path));rmSync(path,{recursive:true,force:true});});return path;}
export const openDatabase=openFixtureConnection;
export function openManaged(connection:Connection,log:string){return openNoteDatabase(root(dirname(log)),connection,log);}
export function openStore(connection:Connection,objects:string){const directory=dirname(objects),path=directory.endsWith('/data')?dirname(directory):directory;return openNoteStore(root(path),connection,objects);}
export function retainService(path:string,close:()=>Promise<void>):void{retain(root(path),close);}
export async function openObserver(filename:string):Promise<Connection>{const connection=await WorkerConnection.open(filename,{libraryPath:sqliteLibraryResource(process.platform,process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),readonly:true});retainService(dirname(filename),()=>connection.close());after(()=>connection.close());return connection;}
