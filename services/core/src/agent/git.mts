// Original Codex git-utils host adapter, e363b08c, Apache-2.0; pure parsers stay in Agent Core.
import { spawn } from 'node:child_process';
import { stat, realpath } from 'node:fs/promises';
import { isAbsolute, dirname, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { GitError, GitSha, parseLogRecords, parseRemoteUrls, parseStatusPorcelainV2, parseWorktreePorcelain, validateBranchName, type GitRepository, type GitWorktree } from '@research-assistant/agent-core/git';
import { validatePath, type WorkspaceFile, type FileVersion, type FileChange } from '@research-assistant/agent-core/workspace';

const MAX_DIFF_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 10000;
const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

export class GitServiceError extends Error {
  constructor(readonly kind: 'Core' | 'Path' | 'Command' | 'Timeout' | 'Utf8', readonly original?: unknown) {
    super(kind === 'Core' ? (original as Error).message : kind === 'Path' ? 'git path is invalid or outside an authorized directory' : kind === 'Command' ? `git command failed: ${String(original)}` : kind === 'Timeout' ? 'git command timed out' : 'git output is not valid UTF-8', original === undefined ? undefined : { cause: original });
    this.name = 'GitServiceError';
  }
}
const core = <T,>(body: () => T) => {
  try {
    return body();
  } catch (cause) {
    throw cause instanceof GitError ? new GitServiceError('Core', cause) : cause;
  }
};

export interface GitRevisionFile {
  path: string;
  bytes: Uint8Array;
  executable: boolean;
}

function same(a: FileVersion | undefined, b: FileVersion | undefined) {
  return a === undefined ? b === undefined : b !== undefined && a.sha256 === b.sha256 && a.byte_size === b.byte_size && a.executable === b.executable;
}

export function revisionChanges(baseline: readonly WorkspaceFile[], revision: readonly GitRevisionFile[]): FileChange[] {
  if (baseline.length > MAX_SNAPSHOT_FILES || revision.length > MAX_SNAPSHOT_FILES) {
    throw new GitServiceError('Path');
  }
  const before = new Map<string, FileVersion>(), after = new Map<string, FileVersion>();
  for (const file of baseline) {
    try {
      validatePath(file.path);
    } catch {
      throw new GitServiceError('Path');
    }
    if (before.has(file.path))
      throw new GitServiceError('Path');
    before.set(file.path, structuredClone(file.version));
  }
  let total = 0;
  for (const file of revision) {
    try {
      validatePath(file.path);
    } catch {
      throw new GitServiceError('Path');
    }
    total += file.bytes.length;
    if (total > MAX_SNAPSHOT_BYTES)
      throw new GitServiceError('Path');
    if (after.has(file.path))
      throw new GitServiceError('Path');
    after.set(file.path, {
      sha256: createHash('sha256').update(file.bytes).digest('hex'),
      byte_size: BigInt(file.bytes.length),
      executable: file.executable,
    });
  }
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const changes: FileChange[] = [];
  for (const path of paths) {
    const old = before.get(path), now = after.get(path);
    if (same(old, now))
      continue;
    changes.push({
      kind: old === undefined ? 'added' : now === undefined ? 'deleted' : 'modified',
      path,
      before: old ?? null,
      after: now ?? null,
      source: null,
    });
  }
  return changes;
}

export class GitWorkspaceService {
  constructor(private readonly timeoutMs = 10000) {
    if (timeoutMs < 1000 || timeoutMs > 60000)
      throw new GitServiceError('Path');
  }
  static default() {
    return new GitWorkspaceService();
  }
  async inspect(path: string): Promise<GitRepository> {
    const cwd = await canonicalDirectory(path);
    const rawRoot = await this.stdout(cwd, ['rev-parse', '--show-toplevel']);
    const rawGit = await this.stdout(cwd, ['rev-parse', '--git-dir']);
    const root = await canonicalDirectory(rawRoot);
    const git_dir = isAbsolute(rawGit) ? rawGit : join(root, rawGit);
    let head: GitSha | null = null;
    let branch: string | null = null;
    let remote = '';
    try {
      head = new GitSha(await this.stdout(root, ['rev-parse', '--verify', 'HEAD']));
    } catch { }
    try {
      const value = await this.stdout(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      branch = value === '' ? null : value;
    } catch { }
    try {
      remote = await this.stdout(root, ['remote', '-v']);
    } catch { }
    const status = await this.output(root, ['status', '--porcelain=v2', '-z', '--branch']);
    core(() => parseStatusPorcelainV2(status.stdout));
    return {
      root,
      git_dir,
      worktree: root,
      head,
      branch,
      remotes: core(() => parseRemoteUrls(remote)),
    };
  }
  async initialize(path: string) {
    const cwd = await canonicalDirectory(path);
    try {
      const repository = await this.inspect(cwd);
      if (repository.root === cwd)
        return repository;
    } catch { }
    await this.run(cwd, ['init', '--initial-branch=main']);
    return this.inspect(cwd);
  }
  async status(repository: GitRepository) {
    const root = await authorizedRoot(repository);
    const output = await this.output(root, ['status', '--porcelain=v2', '-z', '--branch']);
    return core(() => parseStatusPorcelainV2(output.stdout));
  }
  async listWorktrees(repository: GitRepository) {
    const root = await authorizedRoot(repository);
    const output = await this.stdout(root, ['worktree', 'list', '--porcelain']);
    const worktrees = core(() => parseWorktreePorcelain(output));
    for (const worktree of worktrees) {
      worktree.path = await canonicalDirectory(worktree.path);
    }
    return worktrees;
  }
  async openWorktree(repository: GitRepository, target: string): Promise<GitWorktree> {
    target = await canonicalDirectory(target);
    const worktree = (await this.listWorktrees(repository)).find(worktree => worktree.path === target);
    if (!worktree)
      throw new GitServiceError('Path');
    return worktree;
  }
  async mergeBase(repository: GitRepository, branch: string) {
    core(() => validateBranchName(branch));
    const root = await authorizedRoot(repository);
    let head: string;
    let reference: string;
    try {
      head = await this.stdout(root, ['rev-parse', '--verify', 'HEAD']);
    } catch (cause) {
      if (cause instanceof GitServiceError && cause.kind === 'Command')
        return null;
      throw cause;
    }
    try {
      reference = await this.stdout(root, ['rev-parse', '--verify', branch]);
    } catch (cause) {
      if (cause instanceof GitServiceError && cause.kind === 'Command')
        return null;
      throw cause;
    }
    return this.stdout(root, ['merge-base', head, reference]);
  }
  async createBranch(repository: GitRepository, branch: string, revision: string) {
    core(() => validateBranchName(branch));
    validateRevision(revision);
    await this.run(await authorizedRoot(repository), ['branch', '--', branch, revision]);
  }
  async deleteBranch(repository: GitRepository, branch: string) {
    core(() => validateBranchName(branch));
    if (repository.branch === branch)
      throw new GitServiceError('Path');
    await this.run(await authorizedRoot(repository), ['branch', '-d', '--', branch]);
  }
  async listBranches(repository: GitRepository) {
    const output = await this.stdout(await authorizedRoot(repository), ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
    const branches: string[] = [];
    for (const raw of output.split(/\r?\n/u)) {
      const branch = trim(raw);
      if (branch === '')
        continue;
      core(() => validateBranchName(branch));
      branches.push(branch);
      if (branches.length > 1000)
        throw new GitServiceError('Path');
    }
    return branches;
  }
  async log(repository: GitRepository, limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new GitServiceError('Path');
    }
    const output = await this.output(await authorizedRoot(repository), ['log', '--no-decorate', '--format=%H%x00%ct%x00%s%x00', '-n', String(limit)]);
    return core(() => parseLogRecords(output.stdout));
  }
  async diff(repository: GitRepository) {
    const output = await this.output(await authorizedRoot(repository), ['diff', '--no-ext-diff', '--no-color', '--binary', '--']);
    if (output.stdout.length > MAX_DIFF_BYTES)
      throw new GitServiceError('Path');
    return output.stdout;
  }
  async diffRevisions(repository: GitRepository, from: string, to: string) {
    validateRevision(from);
    validateRevision(to);
    const output = await this.output(await authorizedRoot(repository), ['diff', '--no-ext-diff', '--no-color', '--binary', from, to, '--']);
    if (output.stdout.length > MAX_DIFF_BYTES)
      throw new GitServiceError('Path');
    return output.stdout;
  }
  async commitStaged(repository: GitRepository, message: string) {
    message = trim(message);
    if (message === '' || Buffer.byteLength(message) > 4096 || message.includes('\0')) {
      throw new GitServiceError('Path');
    }
    const [branch, entries] = await this.status(repository);
    if (branch === null || entries.some(entry => entry.unstaged) || entries.length === 0) {
      throw new GitServiceError('Path');
    }
    await this.run(await authorizedRoot(repository), ['commit', '--no-verify', '--message', message]);
    const commit = (await this.log(repository, 1))[0];
    if (!commit)
      throw new GitServiceError('Command', 'commit produced no HEAD');
    return commit;
  }
  async showFile(repository: GitRepository, revision: string, relativePath: string) {
    const sha = core(() => new GitSha(revision));
    try {
      validatePath(relativePath);
    } catch {
      throw new GitServiceError('Path');
    }
    if (Buffer.byteLength(relativePath) > 4096)
      throw new GitServiceError('Path');
    const output = await this.output(await authorizedRoot(repository), ['show', '--no-ext-diff', `${sha.asStr()}:${relativePath}`]);
    if (output.stdout.length > 8 * 1024 * 1024)
      throw new GitServiceError('Path');
    return output.stdout;
  }
  async snapshotRevision(repository: GitRepository, revision: string) {
    const sha = core(() => new GitSha(revision));
    const root = await authorizedRoot(repository);
    const output = await this.stdoutBytes(root, ['ls-tree', '-r', '-z', '--full-tree', '--name-only', sha.asStr()]);
    const files: GitRevisionFile[] = [];
    let total = 0, offset = 0;
    while (offset < output.length) {
      const zero = output.indexOf(0, offset);
      const end = zero < 0 ? output.length : zero;
      const raw = output.subarray(offset, end);
      offset = end + 1;
      if (raw.length === 0)
        continue;
      let path: string;
      try {
        path = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
      } catch {
        throw new GitServiceError('Utf8');
      }
      try {
        validatePath(path);
      } catch {
        throw new GitServiceError('Path');
      }
      if (files.length >= MAX_SNAPSHOT_FILES)
        throw new GitServiceError('Path');
      const bytes = await this.showFile(repository, sha.asStr(), path);
      total += bytes.length;
      if (total > MAX_SNAPSHOT_BYTES)
        throw new GitServiceError('Path');
      let executable = false;
      try {
        const mode = (await this.stdout(root, ['ls-tree', sha.asStr(), '--', path])).split(/\p{White_Space}+/u)[0];
        executable = mode === '100755';
      } catch { }
      files.push({
        path,
        bytes,
        executable,
      });
    }
    return files;
  }
  async createWorktree(repository: GitRepository, target: string, revision: string) {
    const root = await authorizedRoot(repository);
    target = await newChildPath(target);
    validateRevision(revision);
    await this.run(root, ['worktree', 'add', '--detach', target, revision]);
    return target;
  }
  async removeWorktree(repository: GitRepository, target: string, force: boolean) {
    const root = await authorizedRoot(repository);
    target = await canonicalDirectory(target);
    if (!(await this.listWorktrees(repository)).some(worktree => worktree.path === target)) {
      throw new GitServiceError('Path');
    }
    await this.run(root, ['worktree', 'remove', ...(force ? ['--force'] : []), target]);
  }
  private async stdout(cwd: string, args: readonly string[]) {
    const output = await this.output(cwd, args);
    try {
      return trim(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output.stdout));
    } catch {
      throw new GitServiceError('Utf8');
    }
  }
  private async stdoutBytes(cwd: string, args: readonly string[]) {
    return (await this.output(cwd, args)).stdout;
  }
  private async run(cwd: string, args: readonly string[]) {
    await this.output(cwd, args);
  }
  private output(cwd: string, args: readonly string[]) {
    return new Promise<{
      stdout: Buffer;
      stderr: Buffer;
    }>((resolve, reject) => {
      let child;
      try {
        child = spawn('git', ['-c', process.platform === 'win32' ? 'core.hooksPath=NUL' : 'core.hooksPath=/dev/null', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (cause) {
        reject(new GitServiceError('Command', String(cause)));
        return;
      }
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        reject(new GitServiceError('Timeout'));
      }, this.timeoutMs);
      child.stdout.on('data', (bytes: Buffer) => stdout.push(bytes));
      child.stderr.on('data', (bytes: Buffer) => stderr.push(bytes));
      child.once('error', cause => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new GitServiceError('Command', cause.message));
        }
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (settled)
          return;
        settled = true;
        const out = Buffer.concat(stdout), err = Buffer.concat(stderr);
        if (code !== 0) {
          reject(new GitServiceError('Command', trim(err.toString('utf8'))));
        } else {
          resolve({ stdout: out, stderr: err });
        }
      });
    });
  }
}

function validateRevision(value: string) {
  if (trim(value) === '' || Buffer.byteLength(value) > 256 || value.startsWith('-') || /\p{Cc}/u.test(value)) {
    throw new GitServiceError('Path');
  }
}

export async function canonicalDirectory(path: string) {
  if (!isAbsolute(path))
    throw new GitServiceError('Path');
  try {
    const actual = await realpath(path);
    if (!(await stat(actual)).isDirectory())
      throw new GitServiceError('Path');
    return actual;
  } catch {
    throw new GitServiceError('Path');
  }
}

export async function newChildPath(path: string) {
  if (!isAbsolute(path))
    throw new GitServiceError('Path');
  try {
    await stat(path);
    throw new GitServiceError('Path');
  } catch (cause) {
    if (cause instanceof GitServiceError)
      throw cause;
  }
  return join(await canonicalDirectory(dirname(path)), basename(path));
}

export async function authorizedRoot(repository: GitRepository) {
  const root = await canonicalDirectory(repository.root);
  if (repository.worktree !== root)
    throw new GitServiceError('Path');
  return root;
}
