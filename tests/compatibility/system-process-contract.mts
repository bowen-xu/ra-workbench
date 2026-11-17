import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, realpath, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const temporary = path.join(root, '.tmp/stages-1-2/system');
await mkdir(temporary, {recursive: true});
const directory = await mkdtemp(path.join(temporary, 'synthetic-'));
const environment = {PATH: '/Library/TeX/texbin:/usr/bin:/bin', TMPDIR: directory,
  TEXMFVAR: path.join(directory, 'texmf-var'), TEXMFCONFIG: path.join(directory, 'texmf-config')};

async function processState(pid: number): Promise<string | undefined> {
  try {
    const result = await execute('/bin/ps', ['-o', 'stat=', '-p', String(pid)], {timeout: 2000});
    return result.stdout.trim() || undefined;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) return undefined;
    throw error;
  }
}

async function verifyProcessGroup(): Promise<unknown> {
  // Both fixture owners retain the group until the forced-termination boundary.
  const script = `trap '' TERM
    /bin/sh -c 'trap "" TERM; while :; do /bin/sleep 1; done' &
    printf '%s\\n' "$!"
    wait`;
  const child = spawn('/bin/sh', ['-c', script], {detached: true, env: environment,
    cwd: directory, stdio: ['ignore', 'pipe', 'pipe']});
  const exited = once(child, 'close', {signal: AbortSignal.timeout(5000)});
  let descendant: number | undefined;
  try {
    const [chunk] = await once(child.stdout, 'data', {signal: AbortSignal.timeout(5000)}) as [Buffer];
    descendant = Number(chunk.toString('utf8').trim());
    assert.ok(Number.isSafeInteger(descendant) && descendant > 1);
    assert.ok(child.pid);
    const before = await processState(descendant);
    assert.ok(before && !before.startsWith('Z'));
    process.kill(-child.pid, 'SIGTERM');
    assert.ok(await processState(child.pid));
    assert.ok(await processState(descendant));
    process.kill(-child.pid, 'SIGKILL');
    const [code, signal] = await exited;
    assert.equal(code, null);
    assert.equal(signal, 'SIGKILL');
    const descendantAfter = await processState(descendant);
    assert.ok(descendantAfter === undefined || descendantAfter.startsWith('Z'), descendantAfter);
    assert.equal(await processState(child.pid), undefined);
    return {parentReaped: true, descendantRunning: false,
      descendantState: descendantAfter ?? 'absent', sigtermIgnoredThenSigkill: true};
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, 'SIGKILL');
      await exited;
    }
  }
}

async function tool(command: string, args: readonly string[]): Promise<string> {
  const result = await execute(command, [...args], {cwd: directory, env: environment,
    timeout: 45000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8'});
  return result.stdout + result.stderr;
}

async function verifyTex(): Promise<unknown> {
  await mkdir(path.join(directory, 'sections'));
  await mkdir(path.join(directory, 'output'));
  await writeFile(path.join(directory, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\input{sections/introduction}
\end{document}
`);
  await writeFile(path.join(directory, 'sections/introduction.tex'),
    'Synthetic migration fixture.\n\nForward and inverse SyncTeX target.\n');
  const version = await tool('/Library/TeX/texbin/latexmk', ['-v']);
  const output = await tool('/Library/TeX/texbin/latexmk', ['-norc', '-pdf', '-interaction=nonstopmode',
    '-file-line-error', '-synctex=1', '-no-shell-escape', '-outdir=output', 'main.tex']);
  assert.ok(output.includes('-no-shell-escape'));
  const pdf = path.join(directory, 'output/main.pdf');
  const bytes = await readFile(pdf);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok((await stat(path.join(directory, 'output/main.synctex.gz'))).size > 0);
  const source = await realpath(path.join(directory, 'sections/introduction.tex'));
  const forward = await tool('/Library/TeX/texbin/synctex', ['view', '-i', `3:1:${source}`, '-o', pdf]);
  const field = (name: string): string => {
    const result = new RegExp(`^${name}:(.+)$`, 'm').exec(forward)?.[1]?.trim();
    assert.ok(result, `missing SyncTeX ${name}`);
    return result;
  };
  const inverse = await tool('/Library/TeX/texbin/synctex', ['edit', '-o',
    `${field('Page')}:${field('x')}:${field('y')}:${pdf}`]);
  assert.ok(inverse.includes('sections/introduction.tex'));
  assert.match(inverse, /^Line:3$/m);
  return {version: version.split('\n').find(line => line.includes('Version')),
    pdfBytes: bytes.length, forwardPage: Number(field('Page')), inverseLine: 3,
    shellEscapeDisabled: true, rcDisabled: true};
}

if (process.platform !== 'darwin') throw new Error('SYSTEM_SPIKE_PLATFORM_UNVERIFIED');
const result = {platform: process.platform, node: process.version, directory,
  processGroup: await verifyProcessGroup(), tex: await verifyTex(),
  pending: ['production process-owner identity and late-event races',
    'Windows process-tree termination', 'production compile lease and source-manifest fencing']};
await writeFile(path.join(temporary, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
