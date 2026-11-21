// Original store ownership: stop owned services, close the SQL/log pair, then remove its directory.
import {openFixtureConnection as open} from '../sqlite-fixture-owner.mts';
import {closeDatabase} from '../catalog-child-original/sql-fixture.mts';
import {Database} from '../../../../src/data-interface/index.mts';
import {AppStore} from '../../../../src/storage/index.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
type Root={readonly path:string};
const roots=new WeakMap<Root,{databases:Set<Database>;services:Set<()=>Promise<void>>}>();
const connections=new WeakMap<Connection,Root>();
function owners(root:Root){let value=roots.get(root);if(value===undefined){value={databases:new Set(),services:new Set()};roots.set(root,value);}return value;}
export function retainService(root:Root,close:()=>Promise<void>):void{owners(root).services.add(close);}
export async function closeFixtureRoot(root:Root):Promise<void>{const value=owners(root);for(const close of [...value.services].reverse()){await close();value.services.delete(close);}for(const database of [...value.databases].reverse())await closeDatabase(database);}
export function openFixtureConnection(filename=':memory:'):Promise<Connection>{return open(filename,async connection=>{const root=connections.get(connection);if(root===undefined)await connection.close();else await closeFixtureRoot(root);});}
export async function openNoteDatabase(root:Root,connection:Connection,log:string):Promise<Database>{const database=await Database.open(connection,log);connections.set(connection,root);owners(root).databases.add(database);return database;}
export async function openNoteStore(root:Root,connection:Connection,objects:string):Promise<AppStore>{const database=Database.forCompatibilityFixture(connection);connections.set(connection,root);owners(root).databases.add(database);return AppStore.forTestDatabase(database,objects);}
