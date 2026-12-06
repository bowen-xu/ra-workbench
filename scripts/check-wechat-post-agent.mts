/** Registers the wechat-post MCP server in a real `agent/mcp.toml` and calls
 * its tools through Core's own MCP client: the real configuration parser, the
 * real credential store, a real child process over stdio. Nothing here reaches
 * WeChat — the tool calls are the local ones (account list, project write), and
 * the credential document is synthetic. Run it outside the sandbox:
 * `pnpm check:wechat-post-agent`. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ToolCall} from '@research-assistant/agent-core/model';
import {readFromRoot} from '../services/core/src/agent/mcp-config.mts';
import {JsonMcpCredentialResolver, McpRuntime} from '../services/core/src/agent/mcp-runtime.mts';
import {JsonCredentialStore} from '../services/core/src/ai/credential.mts';

// Like the other check scripts, this one runs from the ra-workbench root
// (`pnpm check:wechat-post-agent`). The plugin is registered in the parent
// repository's `plugins/` directory, beside ra-workbench.
const root = path.resolve(process.cwd());
const plugin = path.join(root, '..', 'plugins', 'ra-wechat-post');
if (!existsSync(path.join(plugin, 'package.json'))) {
  console.error('check_wechat_post_agent_cwd：请在 ra-workbench 根目录运行（找不到 ../plugins/ra-wechat-post）。');
  process.exit(2);
}

// 1. The bundle is current with the source; the configuration pins its digest.
const build = spawnSync(process.execPath, ['scripts/build-wechat-post-mcp.mjs'], {cwd: plugin, stdio: ['ignore', 'pipe', 'inherit']});
assert.equal(build.status, 0, `the MCP bundle did not build (status ${String(build.status)}, error ${String(build.error)}): ${build.stdout?.toString().slice(-400)}`);
const bundle = path.join(plugin, '.tmp', 'mcp', 'main.mjs');
const bundleDigest = createHash('sha256').update(await readFile(bundle)).digest('hex');

// 2. A real configuration root with `agent/mcp.toml`, as the application keeps it.
const run = await mkdtemp(path.join(tmpdir(), 'wechat-post-agent-'));
const configRoot = path.join(run, 'configuration'), workspace = path.join(run, 'workspace');
await mkdir(path.join(configRoot, 'agent'), {recursive: true});
const toml = ['schema_version = 1', '',
  '[servers.wechat_post]',
  'environment_id = "local-run"',
  `revision = "sha256:${bundleDigest}"`,
  `program = ${JSON.stringify(bundle)}`,
  'arguments = []',
  `directory = ${JSON.stringify(plugin)}`,
  'credential_handle = "mcp:wechat-post"',
  '',
  '[servers.wechat_post.environment]',
  `RESEARCH_ASSISTANT_WECHAT_WORKSPACE = ${JSON.stringify(workspace)}`,
  // The server starts through its `#!/usr/bin/env node` shebang; Core passes
  // exactly this environment to the child, so PATH has to come from here.
  `PATH = ${JSON.stringify(process.env.PATH ?? '')}`,
  ''].join('\n');
await writeFile(path.join(configRoot, 'agent', 'mcp.toml'), toml);
const configured = await readFromRoot(configRoot);
assert.equal(configured?.length, 1, 'the configuration did not parse');
assert.equal(configured[0]!.serverId, 'wechat_post');
assert.equal(configured[0]!.credentialHandle, 'mcp:wechat-post');

// 3. The real credential store holds the document the server receives in its
// environment. The values are synthetic; only their format is real.
const credentials = JsonCredentialStore.fromPath(path.join(run, 'ai-credentials.json'));
const credentialDocument = JSON.stringify({version: 1, accounts: {demo: {appId: 'wx1111111111111111', appSecret: 'synthetic-format-only'}}});
await credentials.setMcp('mcp:wechat-post', credentialDocument);

// 4. Core's MCP runtime discovers the server over stdio and executes its tools.
await using runtime = await McpRuntime.buildWithCredentials(configured!, new Set(['wechat_post']), 10_000, new JsonMcpCredentialResolver(credentials));
const names = runtime.definitions().map(definition => definition.name).sort();
assert.ok(names.length >= 22, `too few tools: ${names.length}`);
assert.ok(names.includes('wechat_post__wechat_account_list'), JSON.stringify(names));
assert.ok(names.includes('wechat_post__wechat_publish_status'), JSON.stringify(names));
const call = (name: string, args: Record<string, unknown>): ToolCall =>
  ({namespace: null, rawArgumentsJson: null, callId: `call-${name}`, name, arguments: args});

const listed = await runtime.authorizeAndExecute(call('wechat_post__wechat_account_list', {}));
assert.equal(listed.is_error, false);
// Core's tool result carries the server's text blocks joined as one string.
const listedText = listed.content;
assert.match(listedText, /official_api/u, listedText.slice(0, 300));
assert.match(listedText, /"demo"/u, 'the account from the credential document should be listed');
// The secret itself never leaves the server.
assert.ok(!listedText.includes('synthetic-format-only'), 'the credential document leaked into a tool result');

// A write through the same runtime lands in the workspace the configuration named.
const created = await runtime.authorizeAndExecute(call('wechat_post__wechat_post_create', {title: '真实注册链路核对', sourceLabel: 'agent-check'}));
assert.equal(created.is_error, false);
const projects = await readdir(path.join(workspace, 'projects'));
const stored = JSON.parse(await readFile(path.join(workspace, 'projects', projects[0]!, 'post.json'), 'utf8')) as {title: string};
assert.equal(stored.title, '真实注册链路核对');
const readBack = await runtime.authorizeAndExecute(call('wechat_post__wechat_post_list', {includeContent: false}));
assert.match(readBack.content, /真实注册链路核对/u);

console.log(JSON.stringify({
  status: 'passed',
  server: 'wechat_post',
  revision: `sha256:${bundleDigest.slice(0, 12)}…`,
  tools: names.length,
  calls: ['wechat_account_list', 'wechat_post_create', 'wechat_post_list'],
  workspaceProjects: projects.length,
}, null, 2));
await rm(run, {recursive: true, force: true});
