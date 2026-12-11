// Original Codex-derived skill installer e363b08c, Copyright 2025 OpenAI, Apache-2.0.
// Opaque preview ownership, bounded package staging and revision-bound replacement retain original rollback order.
import { mkdir, lstat, stat, realpath, mkdtemp, readFile, rename, rm, open, unlink } from 'node:fs/promises';
import { join, dirname, basename, isAbsolute, relative as pathRelative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { AsyncMutex } from '../../storage/synchronization.mts';
import { normalComponents } from '../instructions.mts';
import { parseDocument } from '../skills.mts';
import { discover } from './discovery.mts';
import { discover as applicationDiscover } from './application.mts';
import { checkedChild, copyPackage, copyPackageWithBudget } from './import/package.mts';

export { checkedChild, copyPackage, copyPackageWithBudget };
export type Source = {
  kind: 'local';
  directory: string;
} | {
  kind: 'git';
  url: string;
  ref: string | null;
  subdirectory: string | null;
};

export interface Candidate {
  sourceId: string;
  name: string;
  revision: string;
  existingRevision: string | null;
}

export interface Preview {
  importId: string;
  candidates: Candidate[];
  resolvedCommit: string | null;
}

export interface Selection {
  sourceId: string;
  expectedExistingRevision: string | null;
}
export const SourceSerde = defineSerde<Source>({
  kind: 'enum',
  tag: 'kind',
  denyUnknown: true,
  variants: [
    {
      name: 'local',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: { directory: { shape: { kind: 'string' } } },
      },
    },
    {
      name: 'git',
      shape: {
        kind: 'struct',
        denyUnknown: true,
        fields: {
          url: { shape: { kind: 'string' } },
          ref: { shape: { kind: 'option', item: { kind: 'string' } } },
          subdirectory: { shape: { kind: 'option', item: { kind: 'string' } } },
        },
      },
    },
  ],
});
export const CandidateSerde = defineSerde<Candidate>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    sourceId: { shape: { kind: 'string' } },
    name: { shape: { kind: 'string' } },
    revision: { shape: { kind: 'string' } },
    existingRevision: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    importId: { shape: { kind: 'uuid' } },
    candidates: { shape: { kind: 'array', item: CandidateSerde.shape } },
    resolvedCommit: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
export const SelectionSerde = defineSerde<Selection>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    sourceId: { shape: { kind: 'string' } },
    expectedExistingRevision: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});
const MESSAGES = {
  Invalid: '技能包无效、含链接或超过预算',
  Conflict: '技能版本已变化，请重新扫描；同名需要显式更新',
  Unavailable: '无法读取或安装技能包',
  Git: 'Git 获取失败，请检查 HTTPS 地址、ref 与依赖',
};

export class SkillImportError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind]);
    this.name = 'SkillImportError';
  }
  toJSON() {
    return this.kind[0]!.toLowerCase() + this.kind.slice(1);
  }
}
export { SkillImportError as Error };

interface Prepared {
  temporary: string;
  source: Source;
  commit: string | null;
  candidates: Candidate[];
  configuration: string;
}
const imports = new AsyncMutex(new Map<string, Prepared>());

export async function managed(root: string) {
  try {
    await mkdir(root, { recursive: true });
    const canonical = await realpath(root);
    if ((await lstat(root)).isSymbolicLink())
      throw new SkillImportError('Invalid');
    let directory = canonical;
    for (const name of ['.agents', 'skills']) {
      directory = join(directory, name);
      let metadata;
      try {
        metadata = await lstat(directory);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') {
          await mkdir(directory);
          continue;
        }
        throw new SkillImportError('Unavailable');
      }
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
        throw new SkillImportError('Invalid');
      }
    }
    return directory;
  } catch (cause) {
    throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
  }
}

function relative(value: string) {
  if (Buffer.byteLength(value) > 1024 || value === '') {
    throw new SkillImportError('Invalid');
  }
  try {
    normalComponents(value);
  } catch {
    throw new SkillImportError('Invalid');
  }
  return value;
}

async function git(cwd: string, args: readonly string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0, failed = false;
    const fail = () => {
      if (failed)
        return;
      failed = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(fail, 120000);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        fail();
      } else {
        chunks.push(chunk);
      }
    });
    child.stderr.resume();
    child.once('error', () => {
      clearTimeout(timer);
      reject(new SkillImportError('Git'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0 || failed) {
        reject(new SkillImportError('Git'));
        return;
      }
      try {
        resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
      } catch {
        reject(new SkillImportError('Git'));
      }
    });
  });
}

export async function scan(root: string, source: Source): Promise<Preview> {
  const parent = await managed(root);
  let temporary: string;
  try {
    temporary = await mkdtemp(join(parent, '.import-'));
  } catch {
    throw new SkillImportError('Unavailable');
  }
  let retained = false;
  try {
    let commit: string | null = null;
    let origin: string;
    if (source.kind === 'local') {
      if (!isAbsolute(source.directory))
        throw new SkillImportError('Invalid');
      origin = source.directory;
    } else {
      let parsed: URL;
      try {
        parsed = new URL(source.url);
      } catch {
        throw new SkillImportError('Invalid');
      }
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new SkillImportError('Invalid');
      }
      const reference = source.ref ?? 'HEAD';
      if (reference === '' || Buffer.byteLength(reference) > 256 || reference.startsWith('-') || /\p{Cc}/u.test(reference)) {
        throw new SkillImportError('Invalid');
      }
      await git(temporary, ['clone', '--filter=blob:none', '--no-checkout', '--', source.url, 'checkout']);
      const checkout = join(temporary, 'checkout');
      if (source.subdirectory !== null) {
        relative(source.subdirectory);
        await git(checkout, ['sparse-checkout', 'set', '--', source.subdirectory]);
      }
      await git(checkout, ['checkout', reference, '--']);
      const resolved = (await git(checkout, ['rev-parse', 'HEAD'])).replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
      if (!/^[0-9a-fA-F]{40}$/u.test(resolved))
        throw new SkillImportError('Git');
      commit = resolved;
      origin = source.subdirectory === null ? checkout : join(checkout, relative(source.subdirectory));
    }
    const staging = join(temporary, 'packages');
    let isSkill = false;
    try {
      isSkill = (await stat(join(origin, 'SKILL.md'))).isFile();
    } catch { }
    if (isSkill) {
      await mkdir(staging);
      const name = basename(origin);
      relative(name);
      await copyPackage(origin, join(staging, name));
    } else {
      await copyPackage(origin, staging);
    }
    let catalog;
    try {
      catalog = await discover(await realpath(staging), 'import', 8, () => { });
    } catch {
      throw new SkillImportError('Invalid');
    }
    if (catalog.skills.length === 0 || catalog.rejected.length) {
      throw new SkillImportError('Invalid');
    }
    let existing;
    try {
      existing = await applicationDiscover(root);
    } catch {
      throw new SkillImportError('Unavailable');
    }
    const candidates = catalog.skills.map(skill => {
      const sourceId = `.agents/skills/${skill.identity.source_id}`;
      const current = existing.skills.find(item => item.identity.source_id === sourceId || item.name === skill.name);
      return {
        sourceId,
        name: skill.name,
        revision: skill.identity.revision,
        existingRevision: current?.identity.revision ?? null,
      };
    });
    const id = randomUUID();
    await imports.run(async (values) => {
      if (values.size >= 8)
        throw new SkillImportError('Conflict');
      values.set(id, {
        temporary,
        source: structuredClone(source),
        commit,
        candidates,
        configuration: root,
      });
      retained = true;
    });
    return {
      importId: id,
      candidates: structuredClone(candidates),
      resolvedCommit: commit,
    };
  } catch (cause) {
    throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
  } finally {
    if (!retained)
      await rm(temporary, { recursive: true, force: true });
  }
}
const inside = (parent: string, child: string) => {
  const below = pathRelative(parent, child);
  return below === '' || below !== '..' && !below.startsWith('..' + sep) && !isAbsolute(below);
};

export async function install(root: string, id: string, selections: readonly Selection[]) {
  return imports.run(async (values) => {
    const preview = values.get(id);
    if (!preview)
      throw new SkillImportError('Conflict');
    if (preview.configuration !== root || selections.length === 0 || selections.length > 256) {
      throw new SkillImportError('Invalid');
    }
    const parent = await managed(root), seen = new Set<string>();
    let catalog;
    try {
      catalog = await applicationDiscover(root);
    } catch {
      throw new SkillImportError('Unavailable');
    }
    const operations: {
      stage: string;
      target: string;
      backup: string;
      exists: boolean;
    }[] = [];
    try {
      for (const selection of selections) {
        if (seen.has(selection.sourceId))
          throw new SkillImportError('Invalid');
        seen.add(selection.sourceId);
        const candidate = preview.candidates.find(item => item.sourceId === selection.sourceId);
        if (!candidate)
          throw new SkillImportError('Invalid');
        const old = catalog.skills.find(skill => skill.identity.source_id === selection.sourceId);
        const sameName = catalog.skills.find(skill => skill.name === candidate.name);
        const existing = old ?? sameName;
        if ((existing?.identity.revision ?? null) !== selection.expectedExistingRevision) {
          throw new SkillImportError('Conflict');
        }
        const destination = existing?.identity.source_id ?? selection.sourceId;
        if (!selection.sourceId.startsWith('.agents/skills/') || !destination.startsWith('.agents/skills/')) {
          throw new SkillImportError('Invalid');
        }
        const selected = relative(selection.sourceId.slice(15));
        const destinationRelative = relative(destination.slice(15));
        const source = dirname(join(preview.temporary, 'packages', selected));
        const target = dirname(join(parent, destinationRelative));
        const stage = join(preview.temporary, `install-${operations.length}`);
        await copyPackage(source, stage);
        const parsed = parseDocument('application', selection.sourceId, candidate.name, await readFile(join(stage, 'SKILL.md')));
        if (parsed.descriptor.identity.revision !== candidate.revision) {
          throw new SkillImportError('Conflict');
        }
        if (operations.some(old => inside(old.target, target) || inside(target, old.target))) {
          throw new SkillImportError('Invalid');
        }
        operations.push({
          stage,
          target,
          backup: join(preview.temporary, `backup-${operations.length}`),
          exists: existing !== undefined,
        });
      }
      const metadata = {
        source: preview.source,
        resolvedCommit: preview.commit,
        installed: preview.candidates.filter(candidate => seen.has(candidate.sourceId)).map(candidate => ({ ...candidate })),
      };
      const metadataRoot = await checkedChild(root, 'agent/skill-origins');
      const temporary = join(metadataRoot, `.skill-origin-${randomUUID()}.tmp`);
      const file = await open(temporary, 'wx', 0o600);
      try {
        const bytes = encodeCanonicalJsonValue(metadata);
        let offset = 0;
        while (offset < bytes.length) {
          offset += (await file.write(bytes, offset, bytes.length - offset, null)).bytesWritten;
        }
        await file.sync();
        for (const operation of operations) {
          await checkedChild(parent, pathRelative(parent, dirname(operation.target)));
          let metadata;
          try {
            metadata = await lstat(operation.target);
          } catch (cause) {
            if (!operation.exists && (cause as NodeJS.ErrnoException)?.code === 'ENOENT') {
              continue;
            }
            throw new SkillImportError('Conflict');
          }
          if (!operation.exists || !metadata.isDirectory() || metadata.isSymbolicLink()) {
            throw new SkillImportError('Conflict');
          }
        }
        let done = 0;
        try {
          for (const operation of operations) {
            if (operation.exists)
              await rename(operation.target, operation.backup);
            try {
              await rename(operation.stage, operation.target);
            } catch {
              if (operation.exists) {
                try {
                  await rename(operation.backup, operation.target);
                } catch { }
              }
              throw new SkillImportError('Unavailable');
            }
            done++;
          }
          const directory = await open(parent, 'r');
          try {
            await directory.sync();
          } finally {
            await directory.close();
          }
          await rename(temporary, join(metadataRoot, `${id}.json`));
        } catch (cause) {
          for (const operation of operations.slice(0, done).reverse()) {
            await rm(operation.target, { recursive: true });
            if (operation.exists)
              await rename(operation.backup, operation.target);
          }
          throw cause;
        }
        values.delete(id);
        await rm(preview.temporary, { recursive: true, force: true });
      } finally {
        await file.close();
        try {
          await unlink(temporary);
        } catch { }
      }
    } catch (cause) {
      throw cause instanceof SkillImportError ? cause : new SkillImportError('Unavailable');
    }
  });
}

export async function remove(root: string, sourceId: string, revision: string) {
  return imports.run(async () => {
    let current;
    try {
      current = await applicationDiscover(root);
    } catch {
      throw new SkillImportError('Unavailable');
    }
    if (!current.skills.some(skill => skill.identity.source_id === sourceId && skill.identity.revision === revision)) {
      throw new SkillImportError('Conflict');
    }
    if (!sourceId.startsWith('.agents/skills/')) {
      throw new SkillImportError('Invalid');
    }
    const path = relative(sourceId.slice(15));
    const parent = await managed(root);
    const package_ = dirname(join(parent, path));
    const trash = join(parent, `.removed-${randomUUID()}`);
    try {
      await rename(package_, trash);
      await rm(trash, { recursive: true });
    } catch {
      throw new SkillImportError('Unavailable');
    }
  });
}

export async function cancel(id: string) {
  return imports.run(async (values) => {
    const previous = values.get(id);
    values.delete(id);
    if (previous)
      await rm(previous.temporary, { recursive: true, force: true });
  });
}
