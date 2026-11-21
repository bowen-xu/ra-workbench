import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../src/storage/connection.mts';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

const libraryPath=sqliteLibraryResource(process.platform,process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
const adapters:Readonly<Record<string,(filename:string)=>Promise<Connection>>>= {
  native:filename=>NativeConnection.open(filename,{libraryPath}),
  worker:filename=>WorkerConnection.open(filename,{libraryPath}),
  compatibility:filename=>sqlite3.open(filename),
};
for(const [name,open] of Object.entries(adapters)) {
  test(`online backup restores the same snapshot into an existing ${name} connection`,async()=>{
    const directory=await mkdtemp(path.join(tmpdir(),'ra-backup-'));
    const source=await open(':memory:'),destination=await open(':memory:');
    try {
      source.configure('integerMode','mixed');destination.configure('integerMode','mixed');
      await source.exec('create table records(id integer primary key,n integer,body text,bytes blob);create table audit(id integer);create trigger retain_insert after insert on records begin insert into audit values(new.id);end;');
      const bytes=Buffer.from([0,255,1,0]),body='snapshot\0原文 Ω';
      await source.run('insert into records values(1,?1,?2,?3)',[9223372036854775807n,body,bytes]);
      const filename=path.join(directory,'snapshot.sqlite'),saved=source.backup(filename);
      try {while(!await saved.step(1)) { /* Retain the original incremental backup. */ }}finally{await saved.finish();}
      await source.run('update records set body=?1',['later source']);
      await destination.exec('create table replaced(value text);insert into replaced values(\'original destination\');');
      const restore=destination.backup(filename,'main','main',false);
      try {
        while(!await restore.step(1)) { /* No destination SQL while the backup owns it. */ }
        if(name!=='compatibility')await assert.rejects(destination.get('select 1'),error=>error instanceof Error&&'code'in error&&error.code==='SQLITE_BUSY');
      }finally{await restore.finish();}
      const row=await destination.get('select n,body,bytes from records where id=1');assert.ok(row);
      assert.equal(row.n,9223372036854775807n);assert.equal(row.body,body);assert.ok(row.bytes instanceof Uint8Array);assert.deepEqual(Buffer.from(row.bytes),bytes);
      assert.equal((await destination.get("select count(*) as n from sqlite_schema where name='replaced'"))?.n,0);
      await destination.run('insert into records(id) values(2)');assert.equal((await destination.get('select count(*) as n from audit'))?.n,2);
      assert.equal((await source.get('select body from records'))?.body,'later source');
    }finally{await destination.close();await source.close();await rm(directory,{recursive:true,force:true});}
  });
  if(name==='compatibility')continue;
  test(`missing restore source preserves the ${name} destination`,async()=>{
    const directory=await mkdtemp(path.join(tmpdir(),'ra-backup-missing-')),db=await open(':memory:');
    try {
      await db.exec('create table retained(value text);insert into retained values(\'original\');');
      const filename=path.join(directory,'missing.sqlite'),restore=db.backup(filename,'main','main',false);
      await assert.rejects(restore.step(1));await assert.rejects(restore.finish());
      await assert.rejects(stat(filename),error=>error instanceof Error&&'code'in error&&error.code==='ENOENT');
      assert.equal((await db.get('select value from retained'))?.value,'original');
    }finally{await db.close();await rm(directory,{recursive:true,force:true});}
  });
  test(`closing an unfinished ${name} restore rolls back its destination`,async()=>{
    const directory=await mkdtemp(path.join(tmpdir(),'ra-backup-close-')),filename=path.join(directory,'destination.sqlite'),snapshot=path.join(directory,'snapshot.sqlite');
    const source=await open(':memory:'),destination=await open(filename);
    try {
      await source.exec('create table replacement(body blob);insert into replacement values(zeroblob(100000));');
      const save=source.backup(snapshot);try{while(!await save.step(1)) {}}finally{await save.finish();}
      await destination.exec('create table retained(value text);insert into retained values(\'original\');');
      const restore=destination.backup(snapshot,'main','main',false);assert.equal(await restore.step(1),false);
      await destination.close();const reopened=await open(filename);
      try{assert.equal((await reopened.get('select value from retained'))?.value,'original');}finally{await reopened.close();}
    }finally{if(destination.open)await destination.close();await source.close();await rm(directory,{recursive:true,force:true});}
  });
}
