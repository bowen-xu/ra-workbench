import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {request} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {createReleaseServer, releaseDirectory} from './serve-release.mts';

async function start(t: TestContext, files: Readonly<Record<string, string>>) {
  const parent = await mkdtemp(path.join(tmpdir(), 'release-service-')), root = path.join(parent, 'dist');
  await mkdir(root);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), {recursive: true});
    await writeFile(path.join(root, name), text);
  }
  const server = createReleaseServer(root);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise<void>(done => {server.close(() => done()); server.closeAllConnections();});
    await rm(parent, {recursive: true, force: true});
  });
  const port = (server.address() as AddressInfo).port;
  // The raw path reaches the server, unlike a path normalized by fetch.
  const rawWithHeaders = (pathname: string, method = 'GET') => new Promise<{status: number; body: string; headers: Record<string, string | string[] | undefined>}>((resolve, reject) => {
    const client = request({host: '127.0.0.1', port, path: pathname, method}, response => {
      let body = '';
      response.setEncoding('utf8').on('data', chunk => {body += chunk;}).on('end', () => resolve({status: response.statusCode ?? 0, body, headers: response.headers}));
    });
    client.on('error', reject).end();
  });
  const raw = async (pathname: string, method = 'GET') => {
    const {status, body} = await rawWithHeaders(pathname, method);
    return {status, body};
  };
  return {parent, root, raw, rawWithHeaders};
}

test('the service directory is the passed one, or this project\'s own dist', () => {
  assert.equal(releaseDirectory({RESEARCH_ASSISTANT_RELEASE_DIRECTORY: '/parent/dist'}), '/parent/dist');
  assert.equal(releaseDirectory({}), path.resolve(import.meta.dirname, '../dist'));
});
test('updates and plugin files are served read-only', async t => {
  const {raw} = await start(t, {'latest.json': '{"version":"1.0.0"}', 'plugins/notes/0.1.0.rax': 'bytes'});
  assert.deepEqual(await raw('/latest.json'), {status: 200, body: '{"version":"1.0.0"}'});
  assert.deepEqual(await raw('/plugins/notes/0.1.0.rax'), {status: 200, body: 'bytes'});
  assert.deepEqual(await raw('/latest.json', 'HEAD'), {status: 200, body: ''});
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await raw('/latest.json', method)).status, 405);
  assert.equal((await raw('/plugins/')).status, 404);
});
test('nothing outside the directory, hidden or linked is served', async t => {
  const {parent, root, raw} = await start(t, {'.state/secret': 'x', 'latest.json': '{}'});
  await writeFile(path.join(parent, 'outside'), 'x');
  await symlink(path.join(parent, 'outside'), path.join(root, 'linked'));
  await symlink(parent, path.join(root, 'folder'));
  for (const target of ['/../outside', '/%2e%2e/outside', '/..%2foutside', '/.state/secret', '/linked', '/folder/outside', '/%00', '/%zz'])
    assert.equal((await raw(target)).status, 404, target);
});
test('the plugin list is read for every request', async t => {
  const {root, raw} = await start(t, {'latest.json': '{}'});
  assert.deepEqual(JSON.parse((await raw('/plugins/index.json')).body), {formatVersion: 1, plugins: [], issues: []});
  await mkdir(path.join(root, 'plugins/notes'), {recursive: true});
  await writeFile(path.join(root, 'plugins/notes/0.1.0.rax'), 'not a zip');
  const index = JSON.parse((await raw('/plugins/index.json')).body) as {issues: {file: string; code: string}[]};
  assert.deepEqual(index.issues.map(issue => [issue.file, issue.code]), [['notes/0.1.0.rax', 'plugin_archive_invalid']]);
});
test('offline dictionary manifest and gzipped archive are served with accurate content types', async t => {
  const {rawWithHeaders} = await start(t, {
    'dictionary/ecdict-v2/latest.json': '{"schemaVersion":1,"version":"ecdict-v2"}',
    'dictionary/ecdict-v2/ecdict-v2.tar.gz': 'gzip-bytes',
  });
  const manifest = await rawWithHeaders('/dictionary/ecdict-v2/latest.json');
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body, '{"schemaVersion":1,"version":"ecdict-v2"}');
  assert.equal(manifest.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(manifest.headers['cache-control'], 'no-store');

  const archive = await rawWithHeaders('/dictionary/ecdict-v2/ecdict-v2.tar.gz');
  assert.equal(archive.status, 200);
  assert.equal(archive.body, 'gzip-bytes');
  assert.equal(archive.headers['content-type'], 'application/gzip');
  assert.equal(archive.headers['content-length'], String(Buffer.byteLength('gzip-bytes')));

  const head = await rawWithHeaders('/dictionary/ecdict-v2/ecdict-v2.tar.gz', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], String(Buffer.byteLength('gzip-bytes')));
});

test('ecdict-v3 and ecdict-v2 dictionary assets can be served side by side', async t => {
  const {rawWithHeaders} = await start(t, {
    'dictionary/ecdict-v2/latest.json': '{"schemaVersion":1,"version":"ecdict-v2"}',
    'dictionary/ecdict-v2/ecdict-v2.tar.gz': 'v2-gzip-bytes',
    'dictionary/ecdict-v3/latest.json': '{"schemaVersion":1,"version":"ecdict-v3"}',
    'dictionary/ecdict-v3/ecdict-v3.tar.gz': 'v3-gzip-bytes',
  });
  const v3Manifest = await rawWithHeaders('/dictionary/ecdict-v3/latest.json');
  assert.equal(v3Manifest.status, 200);
  assert.equal(v3Manifest.body, '{"schemaVersion":1,"version":"ecdict-v3"}');
  assert.equal(v3Manifest.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(v3Manifest.headers['cache-control'], 'no-store');

  const v3Archive = await rawWithHeaders('/dictionary/ecdict-v3/ecdict-v3.tar.gz');
  assert.equal(v3Archive.status, 200);
  assert.equal(v3Archive.body, 'v3-gzip-bytes');
  assert.equal(v3Archive.headers['content-type'], 'application/gzip');
  assert.equal(v3Archive.headers['content-length'], String(Buffer.byteLength('v3-gzip-bytes')));

  const v2Manifest = await rawWithHeaders('/dictionary/ecdict-v2/latest.json');
  assert.equal(v2Manifest.status, 200);
  assert.equal(v2Manifest.body, '{"schemaVersion":1,"version":"ecdict-v2"}');
});
