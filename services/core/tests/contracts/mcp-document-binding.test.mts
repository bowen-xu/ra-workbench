import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {rotateMcpRevisions} from '../../src/agent/config/mcp-document.mts';
import {parse} from '../../src/agent/mcp-config.mts';
import {saveMcp} from '../../src/agent/resource-management.mts';
import {SkillImportError} from '../../src/agent/skills/import.mts';
import {TempDir} from '../original/runtime-plugins/native/package-original-fixture.mts';

const body = "environment_id='application'\ntransport='streamable_http'\nurl='https://example.test/mcp'\n";
function hash(text: string): string {return createHash('sha256').update(text).digest('hex');}
function revision(source: string): string {const server = parse(source)[0]; assert.ok(server); return server.revision;}
function stable(source: string): string {const output = rotateMcpRevisions(source); assert.equal(rotateMcpRevisions(output), output); return output;}

test('the original standalone table hash excludes the header and old revision decorations', () => {
  const source = '# document\nschema_version=1\n[servers."docs.x"] # server\n' + body + '# old revision comment\nrevision=[1,2] # old\n# tail\n';
  const output = stable(source);
  assert.equal(revision(output), '0ba29365994c9b40f50583935121dd6e592629eabf296dd1b1c3317b954ea103');
  assert.ok(output.startsWith('# document\nschema_version=1\n[servers."docs.x"] # server\n' + body));
  assert.ok(output.endsWith('# tail\n'));
  assert.equal(output.includes('old revision comment'), false);
  assert.equal(parse(output)[0]?.serverId, 'docs.x');
});

test('named and dotted server declarations keep the same relative table hash', () => {
  for (const [header, prefix] of [['[servers.x]\n', ''], ['', 'servers.x.'], ['[servers]\n', 'x.']] as const) {
    const fields = body.trimEnd().split('\n').map(line => prefix + line).join('\n') + '\n';
    const output = stable('schema_version=1\n' + header + fields);
    assert.equal(revision(output), hash(body));
    assert.ok(output.includes(prefix + 'revision = "' + hash(body) + '"'));
  }
});

test('dotted children use original insertion grouping and retain quoted key spellings', () => {
  const lines = ["environment_id='application'", "program='/usr/bin/synthetic'", "directory='/tmp'", "environment.'LANG' = 'C'", "arguments=['--stdio']", "environment.OTHER='synthetic'"];
  const expected = [...lines.slice(0, 4), lines[5], lines[4]].join('\n') + '\n';
  assert.equal(revision(stable('schema_version=1\n[servers.x]\n' + lines.join('\n') + '\n')), hash(expected));
});

test('standalone display includes inline environments and excludes separately declared child tables', () => {
  const stdio = "environment_id='application'\nprogram='/usr/bin/synthetic'\ndirectory='/tmp'\n";
  const nested = stable('schema_version=1\n[servers.x]\n' + stdio + "[servers.x.environment]\nLANG='C'\n");
  assert.equal(revision(nested), hash(stdio));
  const inline = stable('schema_version=1\n[servers.x]\n' + stdio + "environment={LANG='C'}\n");
  assert.equal(revision(inline), hash(stdio + "environment={LANG='C'}\n"));
});

test('revision subtrees and array tables are removed before the replacement value', () => {
  for (const old of ["[servers.x.revision]\nignored=true\n", "[[servers.x.revision]]\nignored=true\n", "revision.ignored=true\n"]) {
    const output = stable('schema_version=1\n[servers.x]\n' + body + old);
    assert.equal(revision(output), hash(body));
    assert.equal(output.includes('ignored'), false);
  }
});

test('EOF without a newline and multiline values rotate idempotently', () => {
  for (const source of ['schema_version=1\n[servers.x]\n' + body.trimEnd(), 'schema_version=1\n[servers.x]\n' + body + "revision='old'"]) {
    assert.equal(revision(stable(source)), hash(body));
  }
  const multiline = "environment_id='application'\nprogram='/usr/bin/synthetic'\ndirectory='/tmp'\narguments=[\n  'first', # retained\n  'second',\n]\n";
  const output = stable('schema_version=1\n[servers.x]\n' + multiline);
  assert.equal(revision(output), hash(multiline));
  assert.ok(output.includes(multiline));
});

test('each server rotates independently and only changed server input loses its identity', () => {
  const source = 'schema_version=1\n[servers.first]\n' + body + '[servers.second]\n' + body;
  const before = stable(source), after = stable(before.replace('example.test/mcp', 'example.test/changed'));
  assert.notEqual(parse(before)[0]?.revision, parse(after)[0]?.revision);
  assert.equal(parse(before)[1]?.revision, parse(after)[1]?.revision);
});

test('the finite editor rejects non-table server owners, duplicate keys and out-of-domain integers', () => {
  for (const source of ['servers={}', 'servers.x={}', '[[servers]]', '[[servers.x]]', '[servers.x]\nrevision=1\nrevision=2', '[servers.x]\nrevision=9223372036854775808']) assert.throws(() => rotateMcpRevisions(source));
});

test('MCP saves retain CAS ordering and preserve the previous file on invalid input', async () => {
  await using temporary = await TempDir.create();
  await mkdir(join(temporary.path, 'agent'));
  const initial = 'schema_version = 1\n', source = 'schema_version=1\n[servers.x]\n' + body;
  await writeFile(join(temporary.path, 'agent/mcp.toml'), initial);
  const results = await Promise.allSettled([saveMcp(temporary.path, source, initial), saveMcp(temporary.path, source, initial)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failed = results.find(result => result.status === 'rejected');
  assert.ok(failed?.status === 'rejected' && failed.reason instanceof SkillImportError && failed.reason.kind === 'Conflict');
  const saved = await readFile(join(temporary.path, 'agent/mcp.toml'), 'utf8');
  assert.equal(revision(saved), hash(body));
  await assert.rejects(saveMcp(temporary.path, "schema_version=1\n[servers.x]\nunknown='synthetic private input'", saved), cause => cause instanceof SkillImportError && cause.kind === 'Invalid' && !cause.message.includes('synthetic private input'));
  assert.equal(await readFile(join(temporary.path, 'agent/mcp.toml'), 'utf8'), saved);
  assert.deepEqual(await readdir(join(temporary.path, 'agent')), ['mcp.toml']);
});
