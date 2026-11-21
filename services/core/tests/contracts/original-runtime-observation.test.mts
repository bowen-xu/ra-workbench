import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, writeFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {nal_annotation_prepare, nal_mutation, duplicate_review} from '@research-assistant/workbench-backend-sdk';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../src/data-interface/database.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {deadline, waitOwned} from '../../src/runtime-plugins/native/owned-task.mts';
import {fixture as catalogFixture} from '../original/runtime-plugins/general-original/fixture.mts';
import {literatureFixture, readManifest, array, TempDir} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {resourceDirectory} from '../original/runtime-plugins/literature-trace/resource-directory-original.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';

const timeout=<T,>(pending:Promise<T>)=>deadline(8000,signal=>waitOwned(pending,signal));

test('original discovery count follows real failed scans and shared clone state',async()=>{
  await using fixture=await catalogFixture();
  await using clone=fixture.catalog.clone();
  assert.equal(clone.discoveryCount,1n);
  await writeFile(path.join(fixture.directory,'manifest.json'),'{synthetic invalid manifest');
  await assert.rejects(clone.discover());assert.equal(fixture.catalog.discoveryCount,2n);
  await assert.rejects(fixture.catalog.discover());assert.equal(clone.discoveryCount,3n);
  await assert.rejects(clone.package(fixture.key));assert.equal(clone.discoveryCount,3n);
});

test('original owned admission notifications follow accepted resources and precede the actual host wait', {skip:process.platform==='win32'},async t=>{
  const fixture=await literatureFixture(t,Buffer.from('synthetic host must never start'));
  const root=path.join(fixture.root.path,'writing'),manifestFile=path.join(root,'manifest.json'),manifest=await readManifest(manifestFile);
  for(const id of [nal_annotation_prepare.CAPABILITY_ID,nal_mutation.CAPABILITY_ID,duplicate_review.CAPABILITY_ID])array(manifest.provides).push({id,version:1n});
  await writeFile(manifestFile,encodeJsonValue(manifest));
  for(const file of await readdir(resourceDirectory()))if(/^(nal-bootstrap-|nal-annotation-|nal-mutation-|duplicate-).*\.v1\.sql$/u.test(file))await copyFile(path.join(resourceDirectory(),file),path.join(root,'data',file));
  const selected=(await fixture.catalog.discover()).packages[0];assert.ok(selected);
  const directory=await TempDir.create(t);let database:Database|undefined;
  try{
    const sql=await openFixtureConnection(path.join(directory.path,'store.sqlite3'),async connection=>{if(database)await database.close();else await connection.close();});
    await migrate(sql);database=await Database.open(sql,path.join(directory.path,'data-log'));
    for(const kind of ['annotation','mutation','review'] as const){
      const service=new LiteratureTraceService(fixture.catalog),held=await service.hostMutex.acquire(),observed=Promise.withResolvers<void>();let notifications=0,settled=false;
      service.admissionObserved={notifyOne(){notifications++;observed.resolve();}};
      const pending=kind==='annotation'?service.annotationOwned(database,selected.packageKey,{targetKind:'statement',targetId:'synthetic-target',title:'Synthetic note'}):kind==='mutation'?service.mutationOwned(database,selected.packageKey,{kind:'unlink_annotation',id:'synthetic-annotation'},0n):service.duplicateReviewOwned(database,selected.packageKey,{kind:'Candidates'});
      const rejected=assert.rejects(pending,error=>error instanceof NativeHostError&&error.code==='plugin_host_stopping');
      void pending.then(()=>{settled=true;},()=>{settled=true;observed.resolve();});
      try{
        await timeout(observed.promise);assert.equal(notifications,1,kind);assert.equal(settled,false,kind);assert.equal(service.host,null);
        await timeout(database.withGuard(async guard=>assert.deepEqual(await guard.raw.get('select 17 as value'),{value:17})));
      }finally{service.stopping=true;held.release();}
      await rejected;await timeout(service.shutdown());assert.equal(service.operationOwnersReleased(),true);
    }
    const rejectedService=new LiteratureTraceService(fixture.catalog);let rejectedNotifications=0;
    rejectedService.admissionObserved={notifyOne(){rejectedNotifications++;}};
    await assert.rejects(rejectedService.annotationOwned(database,'f'.repeat(64),{targetKind:'statement',targetId:'synthetic-target',title:'Synthetic note'}));
    assert.equal(rejectedNotifications,0,'rejected resources cannot announce host admission');await rejectedService.shutdown();
  }finally{await database?.close();}
});
