import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {mkdir, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {checkSafeHttpUrl, MetadataHttp} from '../../src/runtime-plugins/metadata-http.mts';
import {code, fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

async function startLocalServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{readonly origin: string; readonly close: () => Promise<void>}> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())),
  };
}

test('checkSafeHttpUrl allows HTTPS and credential-free loopback HTTP only', () => {
  assert.equal(checkSafeHttpUrl(new URL('https://example.org/resource')), null);
  assert.equal(checkSafeHttpUrl(new URL('http://127.0.0.1:8080/test')), null);
  assert.equal(checkSafeHttpUrl(new URL('http://[::1]:8080/test')), null);
  assert.notEqual(checkSafeHttpUrl(new URL('http://example.org/resource')), null);
  assert.notEqual(checkSafeHttpUrl(new URL('https://user:pass@example.org/resource')), null);
  assert.notEqual(checkSafeHttpUrl(new URL('http://user@127.0.0.1:8080/test')), null);
  assert.notEqual(checkSafeHttpUrl(new URL('file:///etc/hosts')), null);
});

test('MetadataHttp enforces redirect safety, 8-hop limit, per-request cookies, and updated User-Agent', async () => {
  const seenUserAgents: string[] = [];
  const seenCookieOnStep2: Array<string | undefined> = [];
  const seenCookieOnFinal: Array<string | undefined> = [];
  const seenCookieOnFresh: Array<string | undefined> = [];
  let origin = '';

  const server = await startLocalServer((req, res) => {
    const url = req.url ?? '/';
    seenUserAgents.push(String(req.headers['user-agent'] ?? ''));
    if (url === '/ua') {
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end(String(req.headers['user-agent'] ?? ''));
      return;
    }
    if (url === '/cookie-start') {
      res.writeHead(302, {
        Location: '/cookie-step2',
        'Set-Cookie': ['sid=alpha123; Path=/', 'scoped=inner; Path=/protected'],
      });
      res.end();
      return;
    }
    if (url === '/cookie-step2') {
      seenCookieOnStep2.push(req.headers.cookie);
      res.writeHead(302, {
        Location: '/protected/done',
        'Set-Cookie': 'token=beta456; Path=/protected',
      });
      res.end();
      return;
    }
    if (url === '/protected/done') {
      seenCookieOnFinal.push(req.headers.cookie);
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end('cookie-ok');
      return;
    }
    if (url === '/protected/fresh') {
      seenCookieOnFresh.push(req.headers.cookie);
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end('fresh-ok');
      return;
    }
    const hopMatch = /^\/hop\/([0-9]+)$/u.exec(url);
    if (hopMatch !== null) {
      const remaining = Number(hopMatch[1]);
      if (remaining > 0) {
        res.writeHead(302, {Location: `/hop/${remaining - 1}`});
        res.end();
      } else {
        res.writeHead(200, {'Content-Type': 'text/plain'});
        res.end('hop-done');
      }
      return;
    }
    if (url === '/redirect-unsafe-http') {
      res.writeHead(302, {Location: 'http://example.invalid/blocked'});
      res.end();
      return;
    }
    if (url === '/redirect-unsafe-creds') {
      res.writeHead(302, {Location: origin.replace('http://', 'http://secret:token@') + '/ua'});
      res.end();
      return;
    }
    if (url === '/redirect-unsafe-scheme') {
      res.writeHead(302, {Location: 'file:///etc/hosts'});
      res.end();
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  origin = server.origin;

  await using client = MetadataHttp.new();
  try {
    // Default UA and optional suffix.
    const uaRes = await client.get(new URL(`${origin}/ua`), 'text/plain', 4096);
    assert.ok('Ok' in uaRes);
    assert.equal(uaRes.Ok.body, 'ResearchAssistant/0.8 (local desktop research tool)');

    const uaSuffixRes = await client.get(new URL(`${origin}/ua`), 'text/plain', 4096, undefined, {
      userAgentSuffix: '(mailto:support@example.org)',
    });
    assert.ok('Ok' in uaSuffixRes);
    assert.equal(uaSuffixRes.Ok.body, 'ResearchAssistant/0.8 (local desktop research tool) (mailto:support@example.org)');

    // Redirect chain with per-request session cookies (not leaked to subsequent independent requests).
    const cookieRes = await client.get(new URL(`${origin}/cookie-start`), 'text/plain', 4096);
    assert.ok('Ok' in cookieRes);
    assert.equal(cookieRes.Ok.body, 'cookie-ok');
    assert.equal(seenCookieOnStep2[0], 'sid=alpha123');
    assert.ok(seenCookieOnFinal[0]?.includes('sid=alpha123'));
    assert.ok(seenCookieOnFinal[0]?.includes('scoped=inner'));
    assert.ok(seenCookieOnFinal[0]?.includes('token=beta456'));

    const freshRes = await client.get(new URL(`${origin}/protected/fresh`), 'text/plain', 4096);
    assert.ok('Ok' in freshRes);
    assert.equal(seenCookieOnFresh[0], undefined);

    // Redirect limit bumped to 8: 8 hops succeeds, 9 hops fails.
    const ok8 = await client.get(new URL(`${origin}/hop/8`), 'text/plain', 4096);
    assert.ok('Ok' in ok8);
    assert.equal(ok8.Ok.body, 'hop-done');

    const fail9 = await client.get(new URL(`${origin}/hop/9`), 'text/plain', 4096);
    assert.ok('Err' in fail9);
    assert.equal(fail9.Err.kind, 'send');
    assert.match(fail9.Err.cause, /too many redirects/i);

    // Every redirect target is re-validated against the URL safety rule.
    for (const path of ['/redirect-unsafe-http', '/redirect-unsafe-creds', '/redirect-unsafe-scheme']) {
      const blocked = await client.get(new URL(`${origin}${path}`), 'text/plain', 4096);
      assert.ok('Err' in blocked, `expected ${path} to fail`);
      assert.equal(blocked.Err.kind, 'invalidResolver');
      assert.ok(!blocked.Err.cause.includes('secret:token'));
    }

    // Initial unsafe URL is rejected before sending.
    const unsafeInitial = await client.get(new URL('http://example.invalid/test'), 'text/plain', 4096);
    assert.ok('Err' in unsafeInitial);
    assert.equal(unsafeInitial.Err.kind, 'invalidResolver');
    assert.ok(seenUserAgents.length > 0);
  } finally {
    await server.close();
  }
});

test('MetadataHttp retries transient 429/502/503/504 at most once, streams with byte cap, and supports lenientEncoding', async () => {
  const counts = new Map<string, number>();
  let streamedChunksSent = 0;

  const server = await startLocalServer((req, res) => {
    const url = req.url ?? '/';
    const attempt = (counts.get(url) ?? 0) + 1;
    counts.set(url, attempt);

    if (url === '/retry-503') {
      if (attempt === 1) {
        res.writeHead(503, {'Retry-After': '0'});
        res.end('busy');
        return;
      }
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end('recovered-503');
      return;
    }
    if (url === '/retry-429') {
      if (attempt === 1) {
        res.writeHead(429, {'Retry-After': '0'});
        res.end('rate limited');
        return;
      }
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end('recovered-429');
      return;
    }
    if (url === '/always-502') {
      res.writeHead(502, {'Retry-After': '0'});
      res.end('bad gateway');
      return;
    }
    if (url === '/slow-retry-429') {
      res.writeHead(429, {'Retry-After': '120'});
      res.end('slow retry');
      return;
    }
    if (url === '/stream-huge') {
      res.writeHead(200, {'Content-Type': 'application/octet-stream'});
      const chunk = Buffer.alloc(4096, 0x61);
      let closed = false;
      req.on('close', () => {closed = true;});
      const pump = () => {
        if (closed || streamedChunksSent >= 500) {
          res.end();
          return;
        }
        streamedChunksSent += 1;
        res.write(chunk);
        setImmediate(pump);
      };
      pump();
      return;
    }
    if (url === '/latin1-declared') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=iso-8859-1'});
      res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); // café in iso-8859-1
      return;
    }
    if (url === '/win1252-undeclared') {
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end(Buffer.from([0x93, 0x63, 0x61, 0x66, 0xe9, 0x94])); // “café” in windows-1252
      return;
    }
    if (url === '/win1252-misdeclared-utf8') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(Buffer.from([0x93, 0x68, 0x69, 0x94])); // “hi” in windows-1252
      return;
    }
    if (url === '/binary-redirect') {
      res.writeHead(302, {Location: '/binary-final', 'Set-Cookie': 'dl=1; Path=/'});
      res.end();
      return;
    }
    if (url === '/binary-final') {
      if (attempt === 1) {
        res.writeHead(504, {'Retry-After': '0'});
        res.end();
        return;
      }
      assert.equal(req.headers.cookie, 'dl=1');
      res.writeHead(200, {'Content-Type': 'application/pdf'});
      res.end(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xff, 0xfe, 0x00]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await using client = MetadataHttp.new();
  try {
    // Transient 503 and 429 recover on single retry.
    const r503 = await client.get(new URL(`${server.origin}/retry-503`), 'text/plain', 4096);
    assert.ok('Ok' in r503);
    assert.equal(r503.Ok.body, 'recovered-503');
    assert.equal(counts.get('/retry-503'), 2);

    const r429 = await client.get(new URL(`${server.origin}/retry-429`), 'text/plain', 4096);
    assert.ok('Ok' in r429);
    assert.equal(r429.Ok.body, 'recovered-429');
    assert.equal(counts.get('/retry-429'), 2);

    // Bounded to max 1 retry (2 total requests).
    const r502 = await client.get(new URL(`${server.origin}/always-502`), 'text/plain', 4096);
    assert.ok('Err' in r502);
    assert.equal(r502.Err.kind, 'status');
    assert.equal(r502.Err.status, 502);
    assert.equal(counts.get('/always-502'), 2);

    // Abort during Retry-After sleep stops promptly.
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error('caller cancelled')), 40);
    const startMs = Date.now();
    const aborted = await client.get(new URL(`${server.origin}/slow-retry-429`), 'text/plain', 4096, abort.signal);
    const elapsedMs = Date.now() - startMs;
    assert.ok('Err' in aborted);
    assert.equal(aborted.Err.kind, 'send');
    assert.ok(elapsedMs < 1_500, `expected prompt abort, took ${elapsedMs}ms`);

    // Streaming size cap aborts oversized chunked responses without buffering all 500 chunks.
    const oversized = await client.getBinary(new URL(`${server.origin}/stream-huge`), '*/*', 8192);
    assert.ok('Err' in oversized);
    assert.equal(oversized.Err.kind, 'tooLarge');
    assert.ok(streamedChunksSent < 200, `expected early abort, server sent ${streamedChunksSent} chunks`);

    // Strict UTF-8 default stays 100% backward compatible.
    const strictFail = await client.get(new URL(`${server.origin}/latin1-declared`), 'text/html', 4096);
    assert.ok('Err' in strictFail);
    assert.equal(strictFail.Err.kind, 'utf8');

    // lenientEncoding respects Content-Type charset and falls back to windows-1252.
    const latin1Ok = await client.get(new URL(`${server.origin}/latin1-declared`), 'text/html', 4096, undefined, {lenientEncoding: true});
    assert.ok('Ok' in latin1Ok);
    assert.equal(latin1Ok.Ok.body, 'café');

    const win1252Ok = await client.get(new URL(`${server.origin}/win1252-undeclared`), 'text/html', 4096, undefined, {lenientEncoding: true});
    assert.ok('Ok' in win1252Ok);
    assert.equal(win1252Ok.Ok.body, '“café”');

    const misdeclaredOk = await client.get(new URL(`${server.origin}/win1252-misdeclared-utf8`), 'text/html', 4096, undefined, {lenientEncoding: true});
    assert.ok('Ok' in misdeclaredOk);
    assert.equal(misdeclaredOk.Ok.body, '“hi”');

    // getBinary preserves raw binary bytes, cookies across redirect, retry, and finalUrl.
    const bin = await client.getBinary(new URL(`${server.origin}/binary-redirect`), 'application/pdf', 4096);
    assert.ok('Ok' in bin);
    assert.equal(bin.Ok.contentType, 'application/pdf');
    assert.equal(bin.Ok.finalUrl, `${server.origin}/binary-final`);
    assert.equal(bin.Ok.finalHttps, false);
    assert.deepEqual(Array.from(bin.Ok.bytes), [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xff, 0xfe, 0x00]);
  } finally {
    await server.close();
  }
});

const IMPORT_PARTICIPANT_BACKEND = `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({
  async get_meta({payload, callParticipant}) {
    return callParticipant('core.http', 'getMetadata', payload);
  },
  async import_from_url({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'importFromUrl', payload);
  },
  async import_from_url_readonly({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'importFromUrl', payload);
  },
  async import_with_fallback({payload, callParticipant}) {
    const attempts = [];
    for (const candidate of payload.candidates) {
      const result = await callParticipant('core.content-objects', 'importFromUrl', candidate);
      attempts.push(result);
      if (result.ok) return {succeeded: result, attempts};
    }
    return {succeeded: null, attempts};
  },
  async import_external({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'importExternalFile', payload);
  },
  async read_bytes({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'readBytes', payload);
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const IMPORT_PARTICIPANT_OPERATIONS = [
  ['get_meta', 'read'],
  ['import_from_url', 'write'],
  ['import_from_url_readonly', 'read'],
  ['import_with_fallback', 'write'],
  ['import_external', 'write'],
  ['read_bytes', 'read'],
] as const;

test('core.http.getMetadata, core.content-objects.importFromUrl, and symlink-safe importExternalFile contracts', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-http'), 'sample-http', [], {
    participants: ['core.http', 'core.content-objects'],
    backend: IMPORT_PARTICIPANT_BACKEND,
    statements: {},
    operations: IMPORT_PARTICIPANT_OPERATIONS,
  });

  const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii');
  const validPdfSha = createHash('sha256').update(validPdf).digest('hex');

  const server = await startLocalServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/latin1') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=iso-8859-1'});
      res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
      return;
    }
    if (url === '/html-landing') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end('<!doctype html><html><body>Access portal</body></html>');
      return;
    }
    if (url === '/fake-pdf') {
      res.writeHead(200, {'Content-Type': 'application/pdf'});
      res.end('<html>not actually a pdf</html>');
      return;
    }
    if (url === '/pdf-redirect') {
      res.writeHead(302, {Location: '/files/doc-42', 'Set-Cookie': 'gate=open; Path=/'});
      res.end();
      return;
    }
    if (url === '/files/doc-42') {
      if (req.headers.cookie !== 'gate=open') {
        res.writeHead(403);
        res.end('missing cookie');
        return;
      }
      res.writeHead(200, {'Content-Type': 'application/pdf'});
      res.end(validPdf);
      return;
    }
    if (url === '/unsafe-redirect') {
      res.writeHead(302, {Location: 'http://example.invalid/doc.pdf'});
      res.end();
      return;
    }
    if (url === '/large-pdf') {
      res.writeHead(200, {'Content-Type': 'application/pdf'});
      res.end(Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4096, 0x20)]));
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });

  try {
    const app = await start(t, f, 15_000);

    // 1. core.http.getMetadata strict vs lenientEncoding.
    const strictMeta = json(await app.run('get_meta', {
      url: `${server.origin}/latin1`,
      accept: 'text/html',
    }, undefined, 'sample-http'));
    assert.equal(strictMeta.ok, false);
    assert.equal(strictMeta.error.kind, 'utf8');

    const lenientMeta = json(await app.run('get_meta', {
      url: `${server.origin}/latin1`,
      accept: 'text/html',
      lenientEncoding: true,
    }, undefined, 'sample-http'));
    assert.equal(lenientMeta.ok, true);
    assert.equal(lenientMeta.body, 'café');

    // 2. core.content-objects.importFromUrl requires write access.
    await assert.rejects(
      () => app.run('import_from_url_readonly', {
        url: `${server.origin}/pdf-redirect`,
        mimeType: 'application/pdf',
        maxBytes: 1024 * 1024,
      }, undefined, 'sample-http'),
      code('plugin_participant_read_only'),
    );

    // 3. Unsafe initial URL is rejected as invalid_input.
    await assert.rejects(
      () => app.run('import_from_url', {
        url: 'http://example.invalid/file.pdf',
        mimeType: 'application/pdf',
        maxBytes: 1024 * 1024,
      }, 'req-unsafe-url', 'sample-http'),
      code('invalid_input'),
    );

    // 4. Candidate fallback inside a single write transaction: 404, HTML, fake PDF, oversized, unsafe redirect -> valid PDF succeeds!
    const fallback = json(await app.run('import_with_fallback', {
      candidates: [
        {url: `${server.origin}/missing.pdf`, mimeType: 'application/pdf', maxBytes: 1024 * 1024},
        {url: `${server.origin}/html-landing`, mimeType: 'application/pdf', maxBytes: 1024 * 1024},
        {url: `${server.origin}/fake-pdf`, mimeType: 'application/pdf', maxBytes: 1024 * 1024},
        {url: `${server.origin}/large-pdf`, mimeType: 'application/pdf', maxBytes: 512},
        {url: `${server.origin}/unsafe-redirect`, mimeType: 'application/pdf', maxBytes: 1024 * 1024},
        {
          url: `${server.origin}/pdf-redirect`,
          mimeType: 'application/pdf',
          maxBytes: 1024 * 1024,
          requirePrefixBase64: Buffer.from('%PDF-').toString('base64'),
        },
      ],
    }, 'req-fallback-1', 'sample-http'));

    assert.equal(fallback.attempts.length, 6);
    assert.equal(fallback.attempts[0].ok, false);
    assert.equal(fallback.attempts[0].error.kind, 'notFound');
    assert.equal(fallback.attempts[1].ok, false);
    assert.equal(fallback.attempts[1].error.kind, 'invalidFileFormat');
    assert.equal(fallback.attempts[2].ok, false);
    assert.equal(fallback.attempts[2].error.kind, 'invalidFileFormat');
    assert.equal(fallback.attempts[3].ok, false);
    assert.equal(fallback.attempts[3].error.kind, 'tooLarge');
    assert.equal(fallback.attempts[4].ok, false);
    assert.equal(fallback.attempts[4].error.kind, 'invalidResolver');

    assert.deepEqual(fallback.succeeded, {
      ok: true,
      sha256: validPdfSha,
      byteSize: validPdf.byteLength,
      mimeType: 'application/pdf',
      fileName: 'doc-42.pdf',
      finalUrl: `${server.origin}/files/doc-42`,
    });

    // Respects fileNameHint when provided.
    const hinted = json(await app.run('import_from_url', {
      url: `${server.origin}/pdf-redirect`,
      mimeType: 'application/pdf',
      maxBytes: 1024 * 1024,
      fileNameHint: 'custom-report.pdf',
    }, 'req-hinted-1', 'sample-http'));
    assert.equal(hinted.ok, true);
    assert.equal(hinted.fileName, 'custom-report.pdf');
    assert.equal(hinted.sha256, validPdfSha);

    // 5. importExternalFile resolves symlinked regular files safely while rejecting broken/dir/loop symlinks.
    const targetFile = join(f.root, 'real-document.pdf');
    const symlinkFile = join(f.root, 'dragged-link.pdf');
    const brokenLink = join(f.root, 'broken-link.pdf');
    const targetDir = join(f.root, 'some-folder');
    const dirLink = join(f.root, 'folder-link');
    const loopA = join(f.root, 'loop-a.pdf');
    const loopB = join(f.root, 'loop-b.pdf');

    await writeFile(targetFile, validPdf);
    await symlink(targetFile, symlinkFile);
    await symlink(join(f.root, 'does-not-exist.pdf'), brokenLink);
    await mkdir(targetDir, {recursive: true});
    await symlink(targetDir, dirLink);
    await symlink(loopB, loopA);
    await symlink(loopA, loopB);

    const importedLink = json(await app.run('import_external', {
      sourcePath: symlinkFile,
      mimeType: 'application/pdf',
      requirePrefixBase64: Buffer.from('%PDF-').toString('base64'),
    }, 'req-symlink-ok', 'sample-http'));
    assert.deepEqual(importedLink, {
      sha256: validPdfSha,
      mimeType: 'application/pdf',
      byteSize: validPdf.byteLength,
      fileName: 'dragged-link.pdf',
    });

    await assert.rejects(
      () => app.run('import_external', {sourcePath: brokenLink, mimeType: 'application/pdf'}, 'req-broken', 'sample-http'),
      code('not_found'),
    );
    await assert.rejects(
      () => app.run('import_external', {sourcePath: dirLink, mimeType: 'application/pdf'}, 'req-dir-link', 'sample-http'),
      code('invalid_input'),
    );
    await assert.rejects(
      () => app.run('import_external', {sourcePath: loopA, mimeType: 'application/pdf'}, 'req-loop-link', 'sample-http'),
      code('unsafe_path'),
    );

    // 6. Cold reopen verifies imported content object persisted in SQLite & on disk.
    await app.close();
    const reopened = await start(t, f, 15_000);
    const readBack = json(await reopened.run('read_bytes', {sha256: validPdfSha}, undefined, 'sample-http'));
    assert.equal(readBack.sha256, validPdfSha);
    assert.equal(Buffer.from(readBack.bytesBase64, 'base64').toString('ascii'), validPdf.toString('ascii'));
  } finally {
    await server.close();
  }
});
