import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {test} from 'node:test';

const execute = promisify(execFile);
const root = new URL('../../src/', import.meta.url).href;

for (const entry of ['storage/app-store.mts', 'notes/text-change-set.mts',
  'agent/text-tools/note/storage.mts', 'agent/text-tools/note/backend.mts',
  'agent/text-tools/decisions.mts', 'agent/text-tools/note-review/index.mts',
  'agent/text-tools/note-review/history.mts']) {
  test(`fresh ${entry} preserves the original note codec owner and nested wire data`, async () => {
    await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      const root = ${JSON.stringify(root)};
      await import(new URL(${JSON.stringify(entry)}, root));
      const state = await import(new URL('notes/text-change-set.mts', root));
      const storage = await import(new URL('agent/text-tools/note/storage.mts', root));
      const decisions = await import(new URL('agent/text-tools/decisions.mts', root));
      const review = await import(new URL('agent/text-tools/note-review/index.mts', root));
      assert.equal(storage.StoredNoteSerde, state.PageStateSerde);
      const page = {pageId:'page',title:'原始标题',parentId:null,position:7n,
        revision:9007199254740993n,status:'active',document:{title:'原始标题',schemaVersion:1n,pageId:'page',blocks:[]}};
      const pending = {path:'source://notes/page',originalPath:'source://notes/page',
        scopeRequestId:'00000000-0000-4000-8000-000000000001',baseline:page,candidate:page,saved:page,
        reviewDocument:page.document,reviewMetadata:{exists:true,title:page.title,parentId:null,position:7n,status:'active'},
        reviewedMetadata:false,manualEdited:false,imports:[['source','target']]};
      assert.deepEqual(storage.StoredNoteSerde.decode(storage.StoredNoteSerde.encode(page)), page);
      assert.deepEqual(storage.PendingNoteSerde.decode(storage.PendingNoteSerde.encode(pending)), pending);
      assert.deepEqual(storage.PendingNotesSerde.decode(storage.PendingNotesSerde.encode([pending])), [pending]);
      const receipt = {requestId:'00000000-0000-4000-8000-000000000002',proposalId:'proposal',action:'accept',
        generation:9007199254740993n,pages:[page],originals:[pending]};
      assert.deepEqual(decisions.ReceiptSerde.decode(decisions.ReceiptSerde.encode(receipt)), receipt);
      const rich = {requestId:receipt.requestId,proposalId:'proposal',action:'accept',generation:receipt.generation,review:null,pages:[page]};
      assert.deepEqual(review.ReceiptSerde.decode(review.ReceiptSerde.encode(rich)), rich);
      const old = {...page,document:{...page.document,title:null}};
      const upgraded = storage.StoredNoteSerde.decode(storage.StoredNoteSerde.encode(old));
      assert.equal(upgraded.document.title, page.title);
      assert.equal(old.document.title, null);
    `], {timeout: 20_000});
  });
}
