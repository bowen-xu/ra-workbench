import {originalSql} from "../sqlite-hooks.mts";
/** Original five ignored actual-package HTTP acceptance bodies, source only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {TestServer, selected, payload, save, attach, metadata, actualPackage, PDF, json, object, array, INSTANCE_HEADER, TOKEN_HEADER} from './browser-package-original-fixture.mts';
import {temporaryDirectory} from './service-original-fixture.mts';
import {tuple, withDb} from '../recovery/optional-owner-original-fixture.mts';
import {SQL} from './browser-package-original-resources.mts';
test('actual_package_http_capture_pdf_receipts_and_reopen_preserve_original_data', actualPackage, async t => {
  const directory = await temporaryDirectory(t), server = await TestServer.startWithBinding(directory, await selected()); assert.equal(server.shared.store.paperMetadataSource(), undefined);
  const raw = payload(), receipt = object(await save(server, raw)), item = object(array(receipt.items!)[0]!), id = item.itemID; assert.equal(typeof id, 'string'); assert.equal(item.title, 'Ω Captured Paper');
  const attachment = object(await attach(server, 'capture', metadata('pdf', 'parent'))); assert.equal(attachment.itemID, id);
  await withDb(server.shared.store, async db => {const [original] = await tuple(db, SQL[0], [id]); assert.equal(original, json(array(object(raw).items!)[0]!)); assert.ok(typeof original === 'string' && original.includes('"negativeZero":-0.0'));
    assert.deepEqual(await tuple(db, SQL[1], [id]), [1n]); assert.deepEqual(await tuple(db, SQL[2], [id]), ['978-1 234']); await db.run(SQL[3], [id]);});
  assert.deepEqual(await save(server, raw), receipt); assert.deepEqual(await attach(server, 'capture', metadata('pdf', 'parent')), attachment);
  const status = object((await server.post('sessionStatus').json({sessionID: 'capture'}).send()).json()); assert.deepEqual(status.receipt, receipt); assert.deepEqual(status.attachments, [attachment]); await server.shutdown();
  const reopened = await TestServer.startWithBinding(directory, await selected()); assert.deepEqual(await save(reopened, raw), receipt); assert.deepEqual(await attach(reopened, 'capture', metadata('pdf', 'parent')), attachment); assert.deepEqual(await withDb(reopened.shared.store, db => tuple(db, SQL[4], [id])), ['Manual correction']); await reopened.shutdown();
});
test('actual_package_http_batch_snapshot_standalone_and_session_controls_keep_original_semantics', actualPackage, async t => {
  const server = await TestServer.startWithBinding(await temporaryDirectory(t), await selected()), batch = object(payload()); array(batch.items!).push({id: 17n, itemType: 'future-type', title: 'Second Paper'});
  const saved = object(await save(server, batch)); assert.equal(array(saved.items!).length, 2); const second = object(array(saved.items!)[1]!); assert.equal(second.id, 17n); assert.equal(second.itemType, 'document'); assert.equal(object(array(second.warnings!)[0]!).originalItemType, 'future-type');
  assert.equal((await server.post('saveSnapshot').json({sessionID: 'web', title: 'Web page', url: 'https://example.org'}).send()).status, 201);
  const direct = await server.post('saveStandaloneAttachment?sessionID=standalone').header('Content-Type', 'application/pdf').header('X-Metadata', json({title: 'direct.pdf', contentType: 'application/pdf', url: 'https://example.org/direct.pdf'})).body(PDF).send(); assert.equal(direct.status, 201); const standalone = object(direct.json()); assert.equal(standalone.canRecognize, false); assert.equal(standalone.metadataPending, true);
  assert.equal((await server.post('getRecognizedItem').json({sessionID: 'standalone'}).send()).json(), null); assert.equal(object((await server.post('getSelectedCollection').send()).json()).id, 'L1');
  assert.equal((await server.post('updateSession').json({sessionID: 'capture', target: 'C1'}).send()).status, 501); assert.equal((await server.post('saveSnapshot').json({pdf: true}).send()).status, 501);
  assert.deepEqual((await server.post('updateSession').json({sessionID: 'capture', target: 'L1'}).send()).json(), {sessionID: 'capture'});
  const maximum = {sessionID: 'maximum', items: Array.from({length: 128}, (_, index) => ({id: BigInt(index), itemType: 'document', title: `Bounded item ${index}`}))}; assert.equal(array(object(await save(server, maximum)).items!).length, 128);
  maximum.sessionID = 'over-limit'; maximum.items.push({id: 128n, itemType: 'document', title: 'One too many'}); assert.equal((await server.post('saveItems').json(maximum).send()).status, 400);
  assert.equal((await server.post('saveItems').body('x'.repeat(1024 * 1024 + 1)).send()).status, 413); const pdf = Buffer.alloc(64 * 1024 * 1024, 0x20); PDF.copy(pdf);
  assert.equal((await server.post('saveStandaloneAttachment?sessionID=maximum-pdf').header('Content-Type', 'application/pdf').header('X-Metadata', json({title: 'maximum.pdf', contentType: 'application/pdf'})).body(pdf).send()).status, 201); assert.ok((await server.oversizedPdfStatus()).startsWith('HTTP/1.1 413')); await server.shutdown();
});
test('actual_package_http_failures_preserve_original_atomicity_parent_state_and_diagnostics', actualPackage, async t => {
  const server = await TestServer.startWithBinding(await temporaryDirectory(t), await selected()); await withDb(server.shared.store, db => db.exec(SQL[5])); const failed = await server.post('saveItems').json(payload()).send(); assert.equal(failed.status, 500); const error = object(failed.json()); assert.equal(error.error, 'storage_error'); assert.equal(typeof error.requestId, 'string'); assert.equal(typeof error.packageKey, 'string');
  await withDb(server.shared.store, async db => {assert.deepEqual(await tuple(db, SQL[6]), [0n]); await db.exec(SQL[7]);});
  const receipt = object(await save(server, payload())), id = object(array(receipt.items!)[0]!).itemID; await withDb(server.shared.store, db => db.run(SQL[8], [id]));
  const requestPdf = () => server.post('saveAttachment?sessionID=capture').header('Content-Type', 'application/pdf').header('X-Metadata', json(metadata('pdf', 'parent'))).body(PDF).send(); assert.equal((await requestPdf()).status, 404);
  await withDb(server.shared.store, async db => {await db.run(SQL[9], [id]); await db.exec(SQL[10]);});
  assert.equal((await requestPdf()).status, 500); await withDb(server.shared.store, async db => {assert.deepEqual(await tuple(db, SQL[11]), [0n]); await db.exec(SQL[12]);}); await attach(server, 'capture', metadata('pdf', 'parent'));
  assert.equal((await server.post('saveItems').json({sessionID: 'capture', items: [{id: 'parent', itemType: 'document', title: 'Changed'}]}).send()).status, 409);
  const unauthorized = await server.client.post(`http://${server.shared.host}/connector/saveItems`).header('X-Zotero-Connector-API-Version', '3').header('X-Research-Assistant-Connector-API-Version', '2').header(INSTANCE_HEADER, server.shared.instanceId).header(TOKEN_HEADER, '0'.repeat(64)).json(payload()).send(); assert.equal(unauthorized.status, 401); await server.shutdown();
});
test('actual_package_http_unknown_commit_fences_storage_and_reopen_recovers_original_session', actualPackage, async t => {
  const directory = await temporaryDirectory(t), server = await TestServer.startWithBinding(directory, await selected()); await withDb(server.shared.store, async db => {originalSql(db).commitHook(() => true);});
  const response = await server.post('saveItems').json(payload()).send(); assert.equal(response.status, 500); const error = object(response.json()); assert.equal(error.error, 'storage_error'); assert.equal(object(error.saveOutcome!).status, 'unknown'); assert.equal(typeof error.requestId, 'string'); await assert.rejects(server.shared.store.connection()); await server.shutdownFenced();
  const reopened = await TestServer.startWithBinding(directory, await selected()); assert.deepEqual(await withDb(reopened.shared.store, db => tuple(db, SQL[13])), [0n]); const saved = await save(reopened, payload()); assert.deepEqual(await save(reopened, payload()), saved); await reopened.shutdown();
});
test('actual_package_http_late_identifier_error_retains_sql_precedence_and_rolls_back', actualPackage, async t => {
  const server = await TestServer.startWithBinding(await temporaryDirectory(t), await selected()), raw = object(payload()); object(array(raw.items!)[0]!).ISBN = 17n; await withDb(server.shared.store, db => db.exec(SQL[14]));
  const first = await server.post('saveItems').json(raw).send(); assert.equal(first.status, 500); const error = object(first.json()); assert.equal(error.error, 'storage_error'); assert.equal(json(error).includes('private fixture cause'), false); await withDb(server.shared.store, db => db.exec(SQL[15]));
  assert.equal((await server.post('saveItems').json(raw).send()).status, 400); assert.deepEqual(await withDb(server.shared.store, db => tuple(db, SQL[16])), [0n]); await save(server, payload()); await server.shutdown();
});
