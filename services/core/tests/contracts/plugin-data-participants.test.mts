import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readdir, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {code, fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const PARTICIPANT_BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
const text = value => ({kind: 'text', value});
await serveBackend({
  async read_core_views({read}) {
    return {
      tags: (await read('read_tags')).map(([id, name]) => ({id: id.value, name: name.value})),
      objects: (await read('read_objects')).map(([sha, mime, size]) => ({sha: sha.value, mime: mime.value, size: Number(size.value)})),
      projects: (await read('read_projects')).map(([id, title]) => ({id: id.value, title: title.value})),
      members: (await read('read_members')).map(([p, item]) => ({projectId: p.value, itemId: item.value})),
      pages: (await read('read_pages')).map(([id, title, status]) => ({id: id.value, title: title.value, status: status.value})),
      blocks: (await read('read_blocks')).map(([id, pageId, plain]) => ({id: id.value, pageId: pageId.value, plain: plain.value})),
    };
  },
  async direct_base_table({read}) {
    await read('peek_tags_base');
    return null;
  },
  async compose_records({payload, write, callParticipant}) {
    const tags = await callParticipant('core.tags', 'ensure', {names: payload.tags});
    const page = await callParticipant('core.notes', 'createPage', {
      title: payload.pageTitle,
      blocks: [{blockType: 'paragraph', plainText: payload.blockText}],
    });
    const member = await callParticipant('core.project-members', 'attach', {
      projectId: payload.projectId, itemId: payload.itemId,
    });
    const obj = await callParticipant('core.content-objects', 'putBytes', {
      bytesBase64: Buffer.from(payload.objectText, 'utf8').toString('base64'),
      mimeType: 'text/plain',
    });
    const hbs = await callParticipant('core.hbs', 'commitText', {
      documentId: payload.hbsId, content: payload.hbsContent, expectedRevision: 0, receiptId: payload.hbsReceipt,
    });
    await write('record_insert', [text(payload.itemId), text(page.id), text(obj.sha256)]);
    if (payload.failAfter) throw new BackendFailure('sample_forced_rollback', 'abort after participants');
    return {tags, page, member, obj, hbs};
  },
  async verify_authorizer_restored({read, callParticipant}) {
    await callParticipant('core.notes', 'getPage', {id: 'missing'});
    await read('peek_tags_base');
    return null;
  },
  async call_undeclared({callParticipant}) {
    return callParticipant('core.hbs', 'readDocument', {documentId: 'x'});
  },
  async write_in_read_op({callParticipant}) {
    return callParticipant('core.tags', 'ensure', {names: ['blocked']});
  },
  async read_participants({payload, callParticipant}) {
    const page = await callParticipant('core.notes', 'getPage', {id: payload.pageId});
    const bytes = await callParticipant('core.content-objects', 'readBytes', {sha256: payload.sha256});
    const doc = await callParticipant('core.hbs', 'readDocument', {documentId: payload.hbsId});
    return {page, bytes, doc};
  },
  async hbs_replay({payload, callParticipant}) {
    return callParticipant('core.hbs', 'commitText', payload);
  },
  async workspace_roundtrip({payload, callParticipant}) {
    await callParticipant('core.workspace-files', 'createDirectory', {scope: payload.scope, relativePath: 'sub'});
    const written = await callParticipant('core.workspace-files', 'writeText', {
      scope: payload.scope, relativePath: 'sub/doc.txt', content: payload.content,
    });
    await callParticipant('core.workspace-files', 'rename', {
      scope: payload.scope, fromPath: 'sub/doc.txt', toPath: 'sub/final.txt',
    });
    const read = await callParticipant('core.workspace-files', 'readText', {
      scope: payload.scope, relativePath: 'sub/final.txt',
    });
    const listed = await callParticipant('core.workspace-files', 'list', {scope: payload.scope});
    const identity = await callParticipant('core.workspace-files', 'identity', {scope: payload.scope, relativePath: 'sub'});
    return {written, read, listed, identity};
  },
  async workspace_conflict({payload, callParticipant}) {
    return callParticipant('core.workspace-files', 'writeText', {
      scope: payload.scope, relativePath: 'sub/final.txt', content: 'newer', expectedSha256: '0'.repeat(64),
    });
  },
  async workspace_read_only({payload, callParticipant}) {
    return callParticipant('core.workspace-files', 'readText', payload);
  },
  async workspace_action({payload, callParticipant}) {
    return callParticipant('core.workspace-files', payload.action, payload.args);
  },
  async run_process({payload, callParticipant}) {
    return callParticipant('core.process', payload.action, payload.args);
  },
  async project_member_write({payload, callParticipant}) {
    return callParticipant('core.project-members', payload.action, payload.args);
  },
  async project_member_read({payload, callParticipant}) {
    return callParticipant('core.project-members', 'list', payload);
  },
  async import_external_object({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'importExternalFile', payload);
  },
  async read_object_binary({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'openBinaryResult', payload);
  },
  async read_object_inline({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'readBytes', payload);
  },
  async open_binary_in_write({payload, callParticipant}) {
    return callParticipant('core.content-objects', 'openBinaryResult', payload);
  },
  async open_workspace_binary({payload, callParticipant}) {
    return callParticipant('core.workspace-files', 'openBinaryResult', payload);
  },
  async forge_binary_token() {
    return {__coreBinaryResultToken: '00000000-0000-0000-0000-000000000000'};
  },
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const PARTICIPANT_STATEMENTS = {
  read_tags: ['read', 'select id, name from core_tags_v1 order by name', [], [['text', false], ['text', false]]],
  read_objects: ['read', 'select sha256, mime_type, byte_size from core_content_objects_v1 order by sha256', [], [['text', false], ['text', false], ['integer', false]]],
  read_projects: ['read', 'select id, title from core_projects_v1 order by id', [], [['text', false], ['text', false]]],
  read_members: ['read', 'select project_id, item_id from core_project_members_v1 order by project_id, item_id', [], [['text', false], ['text', false]]],
  read_pages: ['read', 'select id, title, status from core_note_pages_v1 order by id', [], [['text', false], ['text', false], ['text', false]]],
  read_blocks: ['read', 'select id, page_id, plain_text from core_note_blocks_v1 order by id', [], [['text', false], ['text', true], ['text', false]]],
  peek_tags_base: ['read', 'select id, name from tags', [], [['text', false], ['text', false]]],
  record_insert: ['write', 'insert into sample_part__records (id, page_id, object_sha) values (?1, ?2, ?3)', [['text', false], ['text', false], ['text', false]], []],
} as const;

const PARTICIPANT_OPERATIONS = [
  ['read_core_views', 'read'],
  ['direct_base_table', 'read'],
  ['compose_records', 'write'],
  ['verify_authorizer_restored', 'read'],
  ['call_undeclared', 'read'],
  ['write_in_read_op', 'read'],
  ['read_participants', 'read'],
  ['hbs_replay', 'write'],
  ['workspace_roundtrip', 'write'],
  ['workspace_conflict', 'write'],
  ['workspace_read_only', 'read'],
  ['workspace_action', 'write'],
  ['run_process', 'read'],
  ['project_member_write', 'write'],
  ['project_member_read', 'read'],
  ['import_external_object', 'write'],
  ['read_object_binary', 'read'],
  ['read_object_inline', 'read'],
  ['open_binary_in_write', 'write'],
  ['open_workspace_binary', 'read'],
  ['forge_binary_token', 'read'],
] as const;

test('Core public read views (migration 243) and first Core participants run atomically and enforce boundaries', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-part'), 'sample-part', [
    'create table sample_part__records (id text primary key, page_id text not null, object_sha text not null);',
  ], {
    reads: ['core_tags_v1', 'core_content_objects_v1', 'core_projects_v1', 'core_project_members_v1', 'core_note_pages_v1', 'core_note_blocks_v1'],
    participants: ['core.tags', 'core.project-members', 'core.notes', 'core.content-objects', 'core.hbs', 'core.workspace-files', 'core.process'],
    backend: PARTICIPANT_BACKEND,
    statements: PARTICIPANT_STATEMENTS,
    operations: PARTICIPANT_OPERATIONS,
  });
  await writePackage(join(f.packages, 'sample-restricted'), 'sample-restricted', [], {
    participants: ['core.tags'],
    backend: PARTICIPANT_BACKEND,
    statements: PARTICIPANT_STATEMENTS,
    operations: PARTICIPANT_OPERATIONS,
  });

  const app = await start(t, f, 15_000);
  await app.core("insert into research_projects(id, title, summary, created_at) values('proj-1', 'Core Project', 's', '2026-12-04T00:00:00.000Z');");

  // 1. Direct access to Core base tables is still denied; authorizer is restored after participant calls.
  await assert.rejects(() => app.run('direct_base_table', {}, undefined, 'sample-part'), code('plugin_data_denied'));
  await assert.rejects(() => app.run('verify_authorizer_restored', {}, undefined, 'sample-part'), code('plugin_data_denied'));

  // 2. Undeclared participant and write participant inside read operation are refused.
  await assert.rejects(() => app.run('call_undeclared', {}, undefined, 'sample-restricted'), code('plugin_participant_denied'));
  await assert.rejects(() => app.run('write_in_read_op', {}, undefined, 'sample-part'), code('plugin_participant_read_only'));

  // 3. Rollback atomicity: plugin failure after participants leaves zero Core rows committed.
  await assert.rejects(() => app.run('compose_records', {
    tags: ['rolled-back-tag'],
    pageTitle: 'Rolled Back Note',
    blockText: 'lost',
    projectId: 'proj-1',
    itemId: 'item-rollback',
    objectText: 'transient',
    hbsId: 'doc-rollback',
    hbsContent: 'transient',
    hbsReceipt: 'hbs-r-0',
    failAfter: true,
  }, 'req-rollback', 'sample-part'), code('sample_forced_rollback', 'rolledBack'));

  const viewsAfterRollback = json(await app.run('read_core_views', {}, undefined, 'sample-part'));
  assert.deepEqual(viewsAfterRollback.tags, []);
  assert.deepEqual(viewsAfterRollback.members, []);
  assert.deepEqual(viewsAfterRollback.pages, []);

  // 4. Successful multi-participant atomic commit + Core public read views + participant readback.
  const committed = json(await app.run('compose_records', {
    tags: ['alpha', 'beta', 'alpha'],
    pageTitle: 'Shared Core Note',
    blockText: 'First block',
    projectId: 'proj-1',
    itemId: 'item-1',
    objectText: 'hello content object',
    hbsId: 'doc-1',
    hbsContent: 'initial body',
    hbsReceipt: 'hbs-r-1',
    failAfter: false,
  }, 'req-commit-1', 'sample-part'));
  assert.equal(committed.tags.tags.length, 2);
  assert.equal(committed.member.attached, true);
  assert.equal(committed.hbs.revision, 1);

  const views = json(await app.run('read_core_views', {}, undefined, 'sample-part'));
  assert.deepEqual(views.tags.map((x: {name: string}) => x.name), ['alpha', 'beta']);
  assert.equal(views.projects[0]?.id, 'proj-1');
  assert.deepEqual(views.members, [{projectId: 'proj-1', itemId: 'item-1'}]);
  assert.equal(committed.member.itemKind, 'source');

  // Typed opaque project members coexist for the same itemId across kinds and detach cleanly without cross-kind impact.
  const typedAttached = json(await app.run('project_member_write', {
    action: 'attach',
    args: {projectId: 'proj-1', itemKind: 'specimen:card', itemId: 'item-1'},
  }, 'req-member-attach-typed', 'sample-part'));
  assert.deepEqual(typedAttached, {attached: true, itemKind: 'specimen:card'});
  const allMembers = json(await app.run('project_member_read', {projectId: 'proj-1'}, undefined, 'sample-part'));
  assert.equal(allMembers.members.length, 2);
  const onlyTyped = json(await app.run('project_member_read', {projectId: 'proj-1', itemKind: 'specimen:card'}, undefined, 'sample-part'));
  assert.deepEqual(onlyTyped.members.map((m: {itemKind: string; itemId: string}) => `${m.itemKind}:${m.itemId}`), ['specimen:card:item-1']);
  await assert.rejects(
    () => app.run('project_member_write', {action: 'attach', args: {projectId: 'proj-1', itemKind: 'not a kind', itemId: 'item-2'}}, 'req-member-bad-kind', 'sample-part'),
    code('invalid_input'),
  );
  const detachedTyped = json(await app.run('project_member_write', {
    action: 'detachItem',
    args: {itemKind: 'specimen:card', itemId: 'item-1'},
  }, 'req-member-detach-typed', 'sample-part'));
  assert.deepEqual(detachedTyped, {deleted: 1, itemKind: 'specimen:card'});
  const remainingSource = json(await app.run('project_member_read', {projectId: 'proj-1'}, undefined, 'sample-part'));
  assert.deepEqual(remainingSource.members.map((m: {itemKind: string; itemId: string}) => `${m.itemKind}:${m.itemId}`), ['source:item-1']);
  assert.equal(views.pages[0]?.title, 'Shared Core Note');
  assert.equal(views.blocks[0]?.plain, 'First block');
  assert.equal(views.objects.some((o: {sha: string}) => o.sha === committed.obj.sha256), true);

  // HBS receipt replay & conflict check.
  const hbsReplay = json(await app.run('hbs_replay', {
    documentId: 'doc-1', content: 'initial body', expectedRevision: 0, receiptId: 'hbs-r-1',
  }, 'req-hbs-replay', 'sample-part'));
  assert.equal(hbsReplay.revision, 1);
  await assert.rejects(() => app.run('hbs_replay', {
    documentId: 'doc-1', content: 'stale edit', expectedRevision: 0, receiptId: 'hbs-r-2',
  }, 'req-hbs-conflict', 'sample-part'), code('revision_conflict'));

  // 5. Scoped workspace files (CRUD, conflict, symlink refusal).
  const ws = json(await app.run('workspace_roundtrip', {scope: 'scope-1', content: 'hello workspace'}, 'req-ws-1', 'sample-part'));
  assert.equal(ws.read.content, 'hello workspace');
  assert.deepEqual(ws.listed.entries.map((e: {relativePath: string}) => e.relativePath), ['sub', 'sub/final.txt']);
  // The identity of a workspace path is the one the filesystem states, as a trust record's grant names it.
  const workspaceRoot = join(app.store.pluginWorkspacesDirectory(), 'sample-part', 'scope-1');
  const {realpath, stat} = await import('node:fs/promises');
  const directory = await stat(await realpath(join(workspaceRoot, 'sub')));
  assert.equal(ws.identity.canonicalPath, await realpath(join(workspaceRoot, 'sub')));
  assert.equal(BigInt(ws.identity.device), BigInt(directory.dev)); assert.equal(BigInt(ws.identity.inode), BigInt(directory.ino));
  // The path is checked the way every read is: a symlink is refused, a missing path is named so.
  await symlink('/etc/hosts', join(workspaceRoot, 'escape-dir-link'));
  await assert.rejects(() => app.run('workspace_read_only', {scope: 'scope-1', relativePath: 'escape-dir-link'}, undefined, 'sample-part'), code('unsafe_path'));
  await assert.rejects(() => app.run('workspace_action', {action: 'identity', args: {scope: 'scope-1', relativePath: 'missing'}}, 'req-id-missing', 'sample-part'), code('not_found'));
  await assert.rejects(() => app.run('workspace_conflict', {scope: 'scope-1'}, 'req-ws-conflict', 'sample-part'), code('file_conflict'));
  await symlink('/etc/hosts', join(app.store.pluginWorkspacesDirectory(), 'sample-part', 'scope-1', 'escape.txt'));
  await assert.rejects(() => app.run('workspace_read_only', {scope: 'scope-1', relativePath: 'escape.txt'}, undefined, 'sample-part'), code('unsafe_path'));
  // Undeclared or Core directories cannot be accessed via adoptedRoot.
  await assert.rejects(() => app.run('workspace_read_only', {adoptedRoot: 'objects', scope: 'scope-1', relativePath: 'x.txt'}, undefined, 'sample-part'), code('workspace_root_denied'));
  await assert.rejects(() => app.run('workspace_read_only', {adoptedRoot: 'note_pages', scope: 'scope-1', relativePath: 'x.txt'}, undefined, 'sample-part'), code('workspace_root_denied'));
  // Binary write/read + copyScope + list with includeHash.
  const binWritten = json(await app.run('workspace_action', {
    action: 'writeBytes', args: {scope: 'scope-bin', relativePath: 'a.bin', bytesBase64: Buffer.from('abc123').toString('base64')},
  }, 'req-bin-w', 'sample-part'));
  assert.equal(binWritten.byteSize, 6);
  const copied = json(await app.run('workspace_action', {
    action: 'copyScope', args: {scope: 'scope-bin', targetScope: 'scope-copy'},
  }, 'req-bin-cp', 'sample-part'));
  assert.equal(copied.copiedFiles, 1);
  const listedCopy = json(await app.run('workspace_action', {
    action: 'list', args: {scope: 'scope-copy', includeHash: true},
  }, 'req-bin-ls', 'sample-part'));
  assert.equal(listedCopy.entries[0]?.sha256, binWritten.sha256);

  // copyScope excludeDirectories matches case-insensitively (e.g. .GIT) and skips .git regular files (worktree pointers).
  await app.run('workspace_action', {action: 'writeText', args: {scope: 'scope-git-src', relativePath: 'main.tex', content: 'ok'}}, 'req-git-src-1', 'sample-part');
  await app.run('workspace_action', {action: 'writeText', args: {scope: 'scope-git-src', relativePath: 'a/.git/config', content: '[core]'}}, 'req-git-src-2', 'sample-part');
  await app.run('workspace_action', {action: 'writeText', args: {scope: 'scope-git-src', relativePath: 'b/.GIT/config', content: '[core]'}}, 'req-git-src-3', 'sample-part');
  await app.run('workspace_action', {action: 'writeText', args: {scope: 'scope-git-src', relativePath: 'c/.git', content: 'gitdir: /elsewhere'}}, 'req-git-src-4', 'sample-part');
  const copiedNoGit = json(await app.run('workspace_action', {
    action: 'copyScope', args: {scope: 'scope-git-src', targetScope: 'scope-git-dst', excludeDirectories: ['.git']},
  }, 'req-git-cp', 'sample-part'));
  assert.equal(copiedNoGit.copiedFiles, 1);
  const listedNoGit = json(await app.run('workspace_action', {
    action: 'list', args: {scope: 'scope-git-dst'},
  }, 'req-git-ls', 'sample-part'));
  assert.deepEqual(
    listedNoGit.entries.filter((e: {kind: string}) => e.kind === 'file').map((e: {relativePath: string}) => e.relativePath),
    ['main.tex'],
  );

  // 6. Bounded child-process execution (probeTools, run, truncation, timeout, invalid program refusal).
  const probed = json(await app.run('run_process', {action: 'probeTools', args: {names: ['node', 'nonexistent_ra_tool_xyz']}}, undefined, 'sample-part'));
  assert.equal(probed.tools[0]?.available, true);
  assert.equal(probed.tools[1]?.available, false);

  const ran = json(await app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-e', 'process.stdout.write("bounded-ok")'], scope: 'scope-1', offline: true},
  }, undefined, 'sample-part'));
  assert.equal(ran.exitCode, 0);
  assert.equal(ran.stdout, 'bounded-ok');
  assert.equal(ran.timedOut, false);

  const truncated = json(await app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-e', 'process.stdout.write("x".repeat(2048))'], scope: 'scope-1', maxOutputBytes: 256, offline: true},
  }, undefined, 'sample-part'));
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.stdout.length, 256);

  const timedOut = json(await app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-e', 'setTimeout(() => {}, 5000)'], scope: 'scope-1', timeoutMs: 200, offline: true},
  }, undefined, 'sample-part'));
  assert.equal(timedOut.timedOut, true);

  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: '/bin/sh', args: ['-c', 'echo hi'], scope: 'scope-1'},
  }, undefined, 'sample-part'), code('invalid_input'));

  // 6a. Bounded stdin / stdinBase64 delivery, early child exit (EPIPE), and limit enforcement.
  const stdinText = 'line1\n中文内容\nline3\n';
  const echoedText = json(await app.run('run_process', {
    action: 'run',
    args: {
      program: 'node',
      args: ['-e', 'const chunks=[]; process.stdin.on("data", c => chunks.push(c)); process.stdin.on("end", () => process.stdout.write(Buffer.concat(chunks)));'],
      scope: 'scope-1',
      stdin: stdinText,
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(echoedText.exitCode, 0);
  assert.equal(echoedText.stdout, stdinText);

  const rawBinary = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x0a, 0x42]);
  const echoedBin = json(await app.run('run_process', {
    action: 'run',
    args: {
      program: 'node',
      args: ['-e', 'const chunks=[]; process.stdin.on("data", c => chunks.push(c)); process.stdin.on("end", () => process.stdout.write(Buffer.concat(chunks)));'],
      scope: 'scope-1',
      stdinBase64: rawBinary.toString('base64'),
      binaryStdout: true,
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(echoedBin.exitCode, 0);
  assert.deepEqual(Buffer.from(echoedBin.stdoutBase64, 'base64'), rawBinary);

  const earlyExit = json(await app.run('run_process', {
    action: 'run',
    args: {
      program: 'node',
      args: ['-e', 'process.exit(0)'],
      scope: 'scope-1',
      stdin: 'x'.repeat(256 * 1024),
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(earlyExit.exitCode, 0);

  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', stdin: 'a', stdinBase64: Buffer.from('a').toString('base64')},
  }, undefined, 'sample-part'), code('invalid_input'));

  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', stdinBase64: 'not!base64'},
  }, undefined, 'sample-part'), code('invalid_input'));

  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', stdin: 'a'.repeat(4 * 1024 * 1024 + 1)},
  }, undefined, 'sample-part'), code('invalid_input'));

  // 6b. Minimal safe env stripping, allowlisted caller env, opt-in pathVar expansion, and Seatbelt confinement.
  const savedAmbient = {
    GIT_DIR: process.env.GIT_DIR,
    TEXMFCNF: process.env.TEXMFCNF,
    PERL5OPT: process.env.PERL5OPT,
    RA_TEST_SECRET: process.env.RA_TEST_SECRET,
    openin_any: process.env.openin_any,
  };
  process.env.GIT_DIR = '/tmp/hijack-git';
  process.env.TEXMFCNF = '/tmp/hijack-texmf';
  process.env.PERL5OPT = '-Mevil';
  process.env.RA_TEST_SECRET = 'top-secret-token';
  process.env.openin_any = 'a';
  try {
    const envInspect = json(await app.run('run_process', {
      action: 'run',
      args: {
        program: 'node',
        scope: 'scope-1',
        cwdRelative: 'sub',
        pathVars: {CEILING: ''},
        env: {
          openin_any: 'p',
          openout_any: 'p',
          shell_escape: 'f',
          NO_COLOR: '1',
          GIT_CEILING_DIRECTORIES: '${pathVar:CEILING}',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
        args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
        offline: true,
      },
    }, undefined, 'sample-part'));
    assert.equal(envInspect.exitCode, 0);
    const childEnv = JSON.parse(envInspect.stdout) as Record<string, string | undefined>;
    assert.equal(childEnv.GIT_DIR, undefined);
    assert.equal(childEnv.TEXMFCNF, undefined);
    assert.equal(childEnv.PERL5OPT, undefined);
    assert.equal(childEnv.RA_TEST_SECRET, undefined);
    assert.equal(childEnv.openin_any, 'p');
    assert.equal(childEnv.openout_any, 'p');
    assert.equal(childEnv.shell_escape, 'f');
    assert.equal(childEnv.NO_COLOR, '1');
    assert.equal(childEnv.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(childEnv.GIT_TERMINAL_PROMPT, '0');
    assert.equal(childEnv.GIT_CEILING_DIRECTORIES, await realpath(workspaceRoot));
    assert.equal(childEnv.HOME, await realpath(join(workspaceRoot, 'sub')));
  } finally {
    for (const [k, v] of Object.entries(savedAmbient)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // Disallowed env keys and unsafe TeX env values are refused.
  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', env: {TEXMFCNF: '/tmp/evil'}},
  }, undefined, 'sample-part'), code('invalid_input'));
  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', env: {shell_escape: 't'}},
  }, undefined, 'sample-part'), code('invalid_input'));
  await assert.rejects(() => app.run('run_process', {
    action: 'run',
    args: {program: 'node', args: ['-v'], scope: 'scope-1', env: {openin_any: 'a'}},
  }, undefined, 'sample-part'), code('invalid_input'));

  // ${pathVar:...} stays literal when pathVars is omitted or outside expandPathVarIndices.
  const literalNoVars = json(await app.run('run_process', {
    action: 'run',
    args: {
      program: 'node',
      scope: 'scope-1',
      args: ['-e', 'process.stdout.write(process.argv[1])', '${pathVar:OUTDIR}.tex'],
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(literalNoVars.exitCode, 0);
  assert.equal(literalNoVars.stdout, '${pathVar:OUTDIR}.tex');

  const selectiveExpand = json(await app.run('run_process', {
    action: 'run',
    args: {
      program: 'node',
      scope: 'scope-1',
      pathVars: {OUTDIR: 'sub'},
      expandPathVarIndices: [3],
      args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', '-outdir=${pathVar:OUTDIR}', '${pathVar:OUTDIR}.tex'],
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(selectiveExpand.exitCode, 0);
  const expandedArgv = JSON.parse(selectiveExpand.stdout) as string[];
  assert.equal(expandedArgv[0], `-outdir=${await realpath(join(workspaceRoot, 'sub'))}`);
  assert.equal(expandedArgv[1], '${pathVar:OUTDIR}.tex');

  // macOS Seatbelt blocks writes/reads outside workdir and does not widen writes for env-only pathVars.
  if (process.platform === 'darwin') {
    const outsideDir = join(f.root, 'outside-secret');
    await mkdir(outsideDir, {recursive: true});
    const outsideSecret = join(outsideDir, 'secret.txt');
    const outsideTarget = join(outsideDir, 'escape.txt');
    await writeFile(outsideSecret, 'SENSITIVE_HOST_DATA');

    const blockedWrite = json(await app.run('run_process', {
      action: 'run',
      args: {
        program: 'node',
        scope: 'scope-1',
        cwdRelative: 'sub',
        pathVars: {CEILING: ''},
        env: {GIT_CEILING_DIRECTORIES: '${pathVar:CEILING}'},
        args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(outsideTarget)}, "pwn")`],
        offline: true,
      },
    }, undefined, 'sample-part'));
    assert.notEqual(blockedWrite.exitCode, 0);

    const blockedParentWrite = json(await app.run('run_process', {
      action: 'run',
      args: {
        program: 'node',
        scope: 'scope-1',
        cwdRelative: 'sub',
        pathVars: {CEILING: ''},
        env: {GIT_CEILING_DIRECTORIES: '${pathVar:CEILING}'},
        args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(join(await realpath(workspaceRoot), 'parent-escape.txt'))}, "pwn")`],
        offline: true,
      },
    }, undefined, 'sample-part'));
    assert.notEqual(blockedParentWrite.exitCode, 0);

    const blockedRead = json(await app.run('run_process', {
      action: 'run',
      args: {
        program: 'node',
        scope: 'scope-1',
        cwdRelative: 'sub',
        args: ['-e', `process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(outsideSecret)}, "utf8"))`],
        offline: true,
      },
    }, undefined, 'sample-part'));
    assert.notEqual(blockedRead.exitCode, 0);
    assert.equal(blockedRead.stdout, '');
  }

  // atomicWriteBytes uses .ra-tmp-* and leaves no temporary files behind.
  const subDirEntries = await readdir(join(workspaceRoot, 'sub'));
  assert.ok(!subDirEntries.some(name => name.includes('.tmp-') || name.startsWith('.ra-tmp-')));

  // 6c. Non-blocking core.process start / poll / cancel lifecycle (releases slot & DB immediately).
  const startedJob = json(await app.run('run_process', {
    action: 'start',
    args: {
      jobId: 'job-ok-1',
      program: 'node',
      scope: 'scope-1',
      pathVars: {SUB: 'sub'},
      expandPathVarIndices: [3],
      returnPathVars: true,
      args: ['-e', 'setTimeout(() => process.stdout.write("async:" + process.argv[1]), 60)', '--', '${pathVar:SUB}'],
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(startedJob.jobId, 'job-ok-1');
  assert.equal(startedJob.status, 'running');
  assert.equal(startedJob.resolvedPathVars?.SUB, await realpath(join(workspaceRoot, 'sub')));

  let polledJob: Record<string, unknown> = {status: 'running'};
  for (let i = 0; i < 60 && polledJob.status === 'running'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 40));
    polledJob = json(await app.run('run_process', {
      action: 'poll',
      args: {jobId: 'job-ok-1', consume: true},
    }, undefined, 'sample-part'));
  }
  assert.equal(polledJob.status, 'completed');
  assert.equal(polledJob.exitCode, 0);
  assert.equal(polledJob.stdout, `async:${await realpath(join(workspaceRoot, 'sub'))}`);
  const afterConsume = json(await app.run('run_process', {
    action: 'poll',
    args: {jobId: 'job-ok-1'},
  }, undefined, 'sample-part'));
  assert.equal(afterConsume.status, 'not_found');

  // Cancelling a long-running background job kills it promptly without blocking other ops.
  const slowJob = json(await app.run('run_process', {
    action: 'start',
    args: {
      jobId: 'job-cancel-1',
      program: 'node',
      scope: 'scope-1',
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      timeoutMs: 30_000,
      offline: true,
    },
  }, undefined, 'sample-part'));
  assert.equal(slowJob.status, 'running');
  await assert.rejects(() => app.run('run_process', {
    action: 'start',
    args: {jobId: 'job-cancel-1', program: 'node', scope: 'scope-1', args: ['-v'], offline: true},
  }, undefined, 'sample-part'), code('conflict'));

  const cancelRes = json(await app.run('run_process', {
    action: 'cancel',
    args: {jobId: 'job-cancel-1'},
  }, undefined, 'sample-part'));
  assert.equal(cancelRes.cancelled, true);
  let cancelledPoll: Record<string, unknown> = {status: 'running'};
  for (let i = 0; i < 60 && cancelledPoll.status === 'running'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 40));
    cancelledPoll = json(await app.run('run_process', {
      action: 'poll',
      args: {jobId: 'job-cancel-1', consume: true},
    }, undefined, 'sample-part'));
  }
  assert.equal(cancelledPoll.status, 'completed');
  assert.equal(cancelledPoll.cancelled, true);

  // 7. Cold reopen verifies persistence of all Core participant records & content bytes.
  await app.close();
  const reopened = await start(t, f, 15_000);
  const readback = json(await reopened.run('read_participants', {
    pageId: committed.page.id, sha256: committed.obj.sha256, hbsId: 'doc-1',
  }, undefined, 'sample-part'));
  assert.equal(readback.page.title, 'Shared Core Note');
  assert.equal(Buffer.from(readback.bytes.bytesBase64, 'base64').toString('utf8'), 'hello content object');
  assert.equal(readback.doc.content, 'initial body');
  assert.equal(readback.doc.revision, 1);
});

test('core.content-objects openBinaryResult returns > 12 MiB objects over native bytes transport', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-large'), 'sample-large', [], {
    participants: ['core.content-objects', 'core.workspace-files'],
    backend: PARTICIPANT_BACKEND,
    statements: PARTICIPANT_STATEMENTS,
    operations: PARTICIPANT_OPERATIONS,
  });
  const app = await start(t, f, 15_000);
  const packageKey = app.packages.find(item => (item.manifest as {id: string}).id === 'sample-large')!.packageKey;

  // Create an 18 MiB synthetic binary object (larger than both 12 MiB inline limit and 16 MiB frame limit).
  const totalBytes = 18 * 1024 * 1024;
  const payload = Buffer.alloc(totalBytes, 0x41);
  Buffer.from('BIN17\n').copy(payload, 0);
  Buffer.from('\n%%END\n').copy(payload, totalBytes - 7);
  const expectedSha = createHash('sha256').update(payload).digest('hex');
  const sourceFile = join(f.root, 'large-object.bin');
  await writeFile(sourceFile, payload);

  const imported = json(await app.run('import_external_object', {
    sourcePath: sourceFile,
    mimeType: 'application/octet-stream',
  }, 'req-import-large-1', 'sample-large'));
  assert.equal(imported.sha256, expectedSha);
  assert.equal(imported.byteSize, totalBytes);

  // Legacy inline readBytes still enforces the 12 MiB JSON frame limit.
  await assert.rejects(
    () => app.run('read_object_inline', {sha256: expectedSha}, undefined, 'sample-large'),
    code('file_too_large'),
  );

  // Native binary transport streams the full 18 MiB object directly without JSON/base64 bloat.
  const binary = await app.service.runTransport({
    packageKey,
    capability: 'sample.storage',
    operation: 'read_object_binary',
    payload: {sha256: expectedSha, requirePrefixBase64: Buffer.from('BIN17').toString('base64')},
  });
  assert.equal(binary.kind, 'bytes');
  assert.equal(binary.bytes.byteLength, totalBytes);
  assert.equal(createHash('sha256').update(binary.bytes).digest('hex'), expectedSha);

  // Prefix mismatch is rejected before reading the full payload.
  await assert.rejects(
    () => app.service.runTransport({
      packageKey,
      capability: 'sample.storage',
      operation: 'read_object_binary',
      payload: {sha256: expectedSha, requirePrefixBase64: Buffer.from('PNG!').toString('base64')},
    }),
    code('invalid_file_format'),
  );

  // Write operations and JSON-only run() callers cannot stage binary responses.
  await assert.rejects(
    () => app.service.runTransport({
      packageKey,
      capability: 'sample.storage',
      operation: 'open_binary_in_write',
      payload: {sha256: expectedSha},
      requestId: 'req-write-bin-1',
    }),
    code('invalid_input'),
  );

  // A forged token is never treated as a binary payload; it stays ordinary JSON.
  const forged = await app.service.runTransport({
    packageKey,
    capability: 'sample.storage',
    operation: 'forge_binary_token',
    payload: {},
  });
  assert.equal(forged.kind, 'json');
  assert.deepEqual(forged.value, {__coreBinaryResultToken: '00000000-0000-0000-0000-000000000000'});

  // core.workspace-files openBinaryResult also streams > 16 MiB workspace files natively.
  const wsDir = join(app.store.pluginWorkspacesDirectory(), 'sample-large', 'ws-bin');
  await mkdir(wsDir, {recursive: true});
  const wsLargeFile = join(wsDir, 'result.pdf');
  const wsPayload = Buffer.alloc(totalBytes, 0x42);
  Buffer.from('%PDF-1.7\n').copy(wsPayload, 0);
  await writeFile(wsLargeFile, wsPayload);
  const wsExpectedSha = createHash('sha256').update(wsPayload).digest('hex');

  const wsBinary = await app.service.runTransport({
    packageKey,
    capability: 'sample.storage',
    operation: 'open_workspace_binary',
    payload: {scope: 'ws-bin', relativePath: 'result.pdf', requirePrefixBase64: Buffer.from('%PDF-').toString('base64')},
  });
  assert.equal(wsBinary.kind, 'bytes');
  assert.equal(wsBinary.bytes.byteLength, totalBytes);
  assert.equal(createHash('sha256').update(wsBinary.bytes).digest('hex'), wsExpectedSha);

  await assert.rejects(
    () => app.service.runTransport({
      packageKey,
      capability: 'sample.storage',
      operation: 'open_workspace_binary',
      payload: {scope: 'ws-bin', relativePath: 'result.pdf', requirePrefixBase64: Buffer.from('PNG!').toString('base64')},
    }),
    code('invalid_file_format'),
  );
  await assert.rejects(
    () => app.service.runTransport({
      packageKey,
      capability: 'sample.storage',
      operation: 'open_workspace_binary',
      payload: {scope: 'ws-bin', relativePath: 'result.pdf', maxBytes: 1024},
    }),
    code('file_too_large'),
  );
  await symlink('/etc/hosts', join(wsDir, 'escape.pdf'));
  await assert.rejects(
    () => app.service.runTransport({
      packageKey,
      capability: 'sample.storage',
      operation: 'open_workspace_binary',
      payload: {scope: 'ws-bin', relativePath: 'escape.pdf'},
    }),
    code('unsafe_path'),
  );
});
