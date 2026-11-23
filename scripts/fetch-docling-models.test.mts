import {describe, it, expect} from 'vitest';
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fetchDoclingModels} from './fetch-docling-models.mts';
import {REQUIRED_MODELS} from './docling-models.mts';

const fixtureDownloader = (failAt?: string) => async (_url: string, target: string): Promise<boolean> => {
  const name = (target.replaceAll('\\', '/').split('/').at(-1) ?? '').replace(/\.download$/u, '');
  if (name === failAt) {
    await writeFile(target, 'partial');
    throw new Error('fixture download failed');
  }
  await writeFile(target, `fixture:${name}`);
  return true;
};

describe('Docling model fetch publication', () => {
  it('atomically publishes required resources and leaves no download markers', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'docling-fetch-'));
    try {
      const directory = resolve(root, 'source');
      await fetchDoclingModels(directory, {downloader: fixtureDownloader()});
      for (const resource of REQUIRED_MODELS) expect((await stat(resolve(directory, resource))).size).toBeGreaterThan(0);
      expect(JSON.parse(await readFile(resolve(directory, 'licenses/SOURCES.json'), 'utf8')).models).toHaveLength(REQUIRED_MODELS.length + 3);
      expect((await readdir(directory, {recursive: true})).filter(name => String(name).endsWith('.download'))).toEqual([]);
    } finally { await rm(root, {recursive: true, force: true}); }
  });

  it('cleans a failed transfer and preserves an existing resource under force refresh', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'docling-fetch-failure-'));
    try {
      const directory = resolve(root, 'source'), first = resolve(directory, REQUIRED_MODELS[0]!);
      await fetchDoclingModels(directory, {downloader: fixtureDownloader()});
      const before = await readFile(first, 'utf8');
      await expect(fetchDoclingModels(directory, {force: true, downloader: fixtureDownloader(REQUIRED_MODELS[1]!)})).rejects.toThrow('fixture download failed');
      expect(await readFile(first, 'utf8')).toBe(before);
      expect((await readdir(directory, {recursive: true})).filter(name => String(name).endsWith('.download'))).toEqual([]);
    } finally { await rm(root, {recursive: true, force: true}); }
  });

  it('removes an obsolete optional sidecar during a forced refresh', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'docling-fetch-sidecar-'));
    try {
      const directory = resolve(root, 'source'), sidecar = resolve(directory, 'tableformer/encoder.onnx.data');
      await fetchDoclingModels(directory, {downloader: fixtureDownloader()});
      await writeFile(sidecar, 'stale sidecar');
      const base = fixtureDownloader();
      const downloader = async (url: string, target: string, options?: {readonly optional?: boolean}) => {
        if (options?.optional && url.endsWith('.data')) return false;
        return base(url, target);
      };
      await fetchDoclingModels(directory, {force: true, downloader});
      await expect(stat(sidecar)).rejects.toMatchObject({code: 'ENOENT'});
    } finally { await rm(root, {recursive: true, force: true}); }
  });
});
