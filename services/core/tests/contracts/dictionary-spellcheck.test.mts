import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {
  checkDictionaryWords,
  isValidDictionarySlot,
  MAX_DICTIONARY_CHECK_WORDS,
  readDictionaryAsset,
  suggestDictionaryWord,
  type ImmutableDictionaryAssets,
} from '../../src/dictionary.mts';
import {
  listUserDictionaryWords,
  addUserDictionaryWord,
  removeUserDictionaryWord,
} from '../../src/user-dictionary.mts';
import {executeCoreCommand} from '../../src/app/command-execution.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {NodeApplicationHandle} from '../../src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {AppStore} from '../../src/storage/index.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {ContextCatalogSource} from '../../src/agent/context-catalog.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrateThrough} from '../original/storage-migration-fixture.mts';

const bytes = (value: string): Uint8Array => Buffer.from(value, 'utf8');

function buildSyntheticAssets(
  words: Record<string, unknown>,
  spelling: readonly (readonly [string, number])[] = [],
) {
  const filesMap = new Map<string, Uint8Array>();
  const shards = new Map<string, Record<string, unknown>>();
  for (const [word, slot] of Object.entries(words)) {
    const key = createHash('sha256').update(word).digest('hex').slice(0, 2);
    const shard = shards.get(key) ?? {};
    shard[word] = slot;
    shards.set(key, shard);
  }
  const files: Record<string, {bytes: number; sha256: string}> = {};
  for (const [key, shard] of shards) {
    const buf = bytes(JSON.stringify(shard));
    filesMap.set(`dictionary/ecdict-v2/${key}.json`, buf);
    files[key] = {bytes: buf.byteLength, sha256: createHash('sha256').update(buf).digest('hex')};
  }
  const spellingFiles: Record<string, {bytes: number; sha256: string}> = {};
  for (const len of new Set(spelling.map(([w]) => w.length))) {
    const name = `spelling-${String(len).padStart(2, '0')}.json`;
    const buf = bytes(JSON.stringify(spelling.filter(([w]) => w.length === len)));
    filesMap.set(`dictionary/ecdict-v2/${name}`, buf);
    spellingFiles[name] = {bytes: buf.byteLength, sha256: createHash('sha256').update(buf).digest('hex')};
  }
  const manifest = bytes(JSON.stringify({
    format: 1,
    sharding: 'sha256-prefix-2',
    schema: 'entry-tuples-v1',
    files,
    suggestions: {schema: 'strip-and-spelling-v1', files: spellingFiles},
  }));
  filesMap.set('dictionary/ecdict-v2/manifest.json', manifest);

  const readCounts = new Map<string, number>();
  const assets: ImmutableDictionaryAssets = {
    get(relativePath: string) {
      readCounts.set(relativePath, (readCounts.get(relativePath) ?? 0) + 1);
      const data = filesMap.get(relativePath);
      return data ? {bytes: data} : null;
    },
  };
  return {assets, filesMap, readCounts};
}

function makeContext(assets: ImmutableDictionaryAssets, store?: AppStore): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PORT');};
  const root = resolve('.tmp/stages-3/dictionary-spellcheck');
  const app = new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.0',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: join(root, 'data'),
      configuration: join(root, 'configuration'),
      cache: join(root, 'cache'),
      home: root,
      resources: join(root, 'resources'),
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
  if (store) app.manage('AppStore', store);
  return {
    application: app,
    webview: {
      resources: {entries: () => [][Symbol.iterator](), add: unavailable, get: unavailable, take: unavailable},
      windowResources: {entries: () => [][Symbol.iterator](), add: unavailable, get: unavailable, take: unavailable},
    },
    updates: {check: unavailable, emit: unavailable, restart: unavailable},
    dictionary: assets,
    download: {downloadDirectory: unavailable},
    noteExport: {assetResolver: unavailable},
    confirmQuit: unavailable,
  };
}

test('isValidDictionarySlot accepts entries with meaning/exchange or lemma links and rejects strip-only/empty shells', () => {
  assert.equal(isValidDictionarySlot({e: [['algorithm', '', 'n. 算法', '', '']], l: []}), true);
  assert.equal(isValidDictionarySlot({e: [['empirical', '', '', 'based on observation', '']], l: []}), true);
  assert.equal(isValidDictionarySlot({e: [['went', '', '', '', '0:go']], l: []}), true);
  assert.equal(isValidDictionarySlot({e: [], l: ['algorithm']}), true);
  assert.equal(isValidDictionarySlot({e: [], l: [], s: ['end-to-end']}), false);
  assert.equal(isValidDictionarySlot({e: [['teh', '', '', '', '']], l: []}), false);
  assert.equal(isValidDictionarySlot(null), false);
});

test('check_dictionary_words batches by shard, caches key sets, filters empty shells, and flags common misspellings', async () => {
  const validAcademic = [
    'algorithm', 'experiment', 'optimization', 'methodology',
    'empirical', 'stochastic', 'convergence', 'receive', 'separate', 'environment', 'the',
  ];
  const lexicon: Record<string, unknown> = Object.fromEntries(
    validAcademic.map(word => [word, {e: [[word, '', `meaning:${word}`, '', '']], l: []}]),
  );
  lexicon['algorithms'] = {e: [], l: ['algorithm']};
  lexicon['end-to-end'] = {e: [['end-to-end', '', '端到端', '', '']], l: []};
  lexicon['endtoend'] = {e: [], l: [], s: ['end-to-end']};
  // Simulate an empty-shell garbage entry in ECDICT that must not be treated as a valid word.
  lexicon['teh'] = {e: [['teh', '', '', '', '']], l: []};

  const {assets, readCounts} = buildSyntheticAssets(lexicon);
  const misspellings = ['algoritm', 'experment', 'optimizaton', 'teh', 'recieve', 'seperate', 'enviroment'];
  const batch = [...validAcademic, 'Algorithms', 'end-to-end', 'endtoend', ...misspellings, 'ALGORITM'];

  const first = await checkDictionaryWords(assets, batch);
  assert.equal(first.available, true);
  assert.deepEqual(first.unknown, ['endtoend', ...misspellings]);

  // Every accessed shard must have been read at most once.
  for (const [path, count] of readCounts) {
    assert.equal(count, 1, `expected single read for ${path}, got ${count}`);
  }
  const readsAfterFirst = new Map(readCounts);

  // Second call on warmed shards hits in-memory key sets with zero additional asset reads.
  const second = await checkDictionaryWords(assets, ['algorithm', 'algoritm', 'algorithms']);
  assert.equal(second.available, true);
  assert.deepEqual(second.unknown, ['algoritm']);
  assert.deepEqual(readCounts, readsAfterFirst);

  // Enforce 4096-word batch cap.
  const tooMany = Array.from({length: MAX_DICTIONARY_CHECK_WORDS + 1}, (_, i) => `w${i}`);
  await assert.rejects(() => checkDictionaryWords(assets, tooMany), /4096/);
});

test('suggest_dictionary_word ranks form variants and Damerau-Levenshtein spelling suggestions on demand', async () => {
  const {assets} = buildSyntheticAssets(
    {
      'end-to-end': {e: [['end-to-end', '', '端到端', '', '']], l: []},
      endtoend: {e: [], l: [], s: ['end-to-end']},
    },
    [
      ['the', 1],
      ['algorithm', 120],
      ['experiment', 180],
      ['optimization', 400],
      ['receive', 90],
      ['separate', 110],
      ['environment', 140],
      ['algorithmic', 900],
    ],
  );

  const formRes = await suggestDictionaryWord(assets, 'end--to--end', 6);
  assert.equal(formRes.available, true);
  assert.deepEqual(formRes.suggestions[0], {word: 'end-to-end', kind: 'form'});

  const cases: ReadonlyArray<readonly [string, string]> = [
    ['algoritm', 'algorithm'],
    ['experment', 'experiment'],
    ['optimizaton', 'optimization'],
    ['teh', 'the'],
    ['recieve', 'receive'],
    ['seperate', 'separate'],
    ['enviroment', 'environment'],
  ];
  for (const [typo, expected] of cases) {
    const res = await suggestDictionaryWord(assets, typo, 6);
    assert.equal(res.available, true);
    assert.equal(res.suggestions[0]?.word, expected, `expected ${expected} as top suggestion for ${typo}, got ${JSON.stringify(res.suggestions)}`);
    assert.equal(res.suggestions[0]?.kind, 'spelling');
  }

  // Respects limit bound.
  const limited = await suggestDictionaryWord(assets, 'algoritm', 1);
  assert.equal(limited.suggestions.length, 1);
});

test('check_dictionary_words and suggest_dictionary_word degrade gracefully when ecdict-v2 is missing and reject tampered shards', async () => {
  const missingAssets: ImmutableDictionaryAssets = {get: () => null};
  assert.deepEqual(await checkDictionaryWords(missingAssets, ['algorithm', 'algoritm']), {unknown: [], extended: [], available: false});
  assert.deepEqual(await suggestDictionaryWord(missingAssets, 'algoritm'), {word: 'algoritm', suggestions: [], available: false});

  const {assets, filesMap} = buildSyntheticAssets({algorithm: {e: [['algorithm', '', '算法', '', '']], l: []}});
  const key = createHash('sha256').update('algorithm').digest('hex').slice(0, 2);
  filesMap.set(`dictionary/ecdict-v2/${key}.json`, bytes('corrupt'));
  await assert.rejects(() => checkDictionaryWords(assets, ['algorithm']), /校验失败/);
});

test('Core commands execute and encode wire results for batch check, suggest, and user dictionary upgrade + cold reopen', async (t: TestContext) => {
  const parent = resolve('.tmp/stages-3/dictionary-spellcheck');
  await mkdir(parent, {recursive: true});
  const dir = await mkdtemp(join(parent, 'upgrade-'));
  const noteProjectionRuntime = await openNoteProjectionRuntime();
  t.after(async () => {
    noteProjectionRuntime.close();
    await rm(dir, {recursive: true, force: true});
  });
  const paths = {
    dataDirectory: join(dir, 'data'),
    agentConfigurationDirectory: join(dir, 'config'),
  };
  const openPorts = () => AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {
    contextCatalogSource: new ContextCatalogSource(),
    noteProjectionRuntime,
  });

  // 1) Create a genuine pre-upgrade version 9 database before opening AppStore.
  {
    await mkdir(paths.dataDirectory, {recursive: true});
    const db = await openFixtureConnection(join(paths.dataDirectory, 'research-assistant.sqlite3'));
    try {
      await migrateThrough(db, 9);
      const beforeVersion = await db.get<{readonly v: number | bigint}>('SELECT MAX(version) AS v FROM schema_migrations');
      assert.equal(Number(beforeVersion?.v), 9);
    } finally {
      await db.close();
    }
  }

  // 2) Open with AppStore -> automatically migrates from version 9 to version 10 and exercises Core commands.
  {
    const store = await AppStore.openWithPaths(paths, openPorts());
    try {
      const {assets} = buildSyntheticAssets(
        {algorithm: {e: [['algorithm', '', '算法', '', '']], l: []}},
        [['algorithm', 100]],
      );
      const ctx = makeContext(assets, store);

      const checkReply = await dispatchCoreCommand(ctx, 'req-1', 'check_dictionary_words', bytes('{"words":["algorithm","algoritm"]}'));
      assert.equal(checkReply.ok, true);
      assert.deepEqual(JSON.parse(Buffer.from(checkReply.result.bytes).toString('utf8')), {unknown: ['algoritm'], extended: [], available: true});

      const suggestReply = await dispatchCoreCommand(ctx, 'req-2', 'suggest_dictionary_word', bytes('{"word":"algoritm","limit":4}'));
      assert.equal(suggestReply.ok, true);
      assert.deepEqual(JSON.parse(Buffer.from(suggestReply.result.bytes).toString('utf8')), {
        word: 'algoritm',
        suggestions: [{word: 'algorithm', kind: 'spelling'}],
        available: true,
      });

      assert.deepEqual(await executeCoreCommand(ctx, 'list_user_dictionary_words', bytes('{}')), []);
      const added1 = await executeCoreCommand(ctx, 'add_user_dictionary_word', bytes('{"word":"  PyTorch  "}')) as {word: string; normalized: string; createdAt: string};
      assert.equal(added1.word, 'PyTorch');
      assert.equal(added1.normalized, 'pytorch');
      assert.ok(added1.createdAt.length > 0);

      // Duplicate normalized word updates display casing without creating a second row.
      const added2 = await executeCoreCommand(ctx, 'add_user_dictionary_word', bytes('{"word":"pytorch"}')) as {word: string; normalized: string};
      assert.equal(added2.word, 'pytorch');
      await executeCoreCommand(ctx, 'add_user_dictionary_word', bytes('{"word":"Ablation"}'));
      const listed = await executeCoreCommand(ctx, 'list_user_dictionary_words', bytes('{}')) as Array<{word: string; normalized: string}>;
      assert.deepEqual(listed.map(item => [item.normalized, item.word]), [['ablation', 'Ablation'], ['pytorch', 'pytorch']]);

      // Invalid empty input is rejected cleanly.
      const badReply = await dispatchCoreCommand(ctx, 'req-3', 'add_user_dictionary_word', bytes('{"word":"   "}'));
      assert.equal(badReply.ok, false);
    } finally {
      await store.sharedAgentConnection().close();
    }
  }

  // 3) Cold reopen from disk with a fresh AppStore: entries must persist intact.
  {
    const reopened = await AppStore.openWithPaths(paths, openPorts());
    try {
      const persisted = await listUserDictionaryWords(reopened);
      assert.deepEqual(persisted.map(item => [item.normalized, item.word]), [['ablation', 'Ablation'], ['pytorch', 'pytorch']]);

      assert.equal(await removeUserDictionaryWord(reopened, 'PYTORCH'), true);
      assert.equal(await removeUserDictionaryWord(reopened, 'pytorch'), false);
      const addedAfter = await addUserDictionaryWord(reopened, 'Overfitting');
      assert.equal(addedAfter.normalized, 'overfitting');
      const remaining = await listUserDictionaryWords(reopened);
      assert.deepEqual(remaining.map(item => item.normalized), ['ablation', 'overfitting']);
    } finally {
      await reopened.sharedAgentConnection().close();
    }
  }
});

test('dictionary commands preserve sanitized host-read diagnostics instead of masking asset errors', async () => {
  const failingAssets: ImmutableDictionaryAssets = {
    async get() {
      throw new Error('ENOENT: no such file or directory, realpath renderer');
    },
  };
  await assert.rejects(
    () => readDictionaryAsset(failingAssets, 'manifest.json'),
    (error: unknown) => typeof error === 'string' && error.startsWith('无法读取本地词库') && error.includes('ENOENT'),
  );
  await assert.rejects(
    () => checkDictionaryWords(failingAssets, ['hello']),
    (error: unknown) => typeof error === 'string' && error.startsWith('无法读取本地词库') && error.includes('ENOENT'),
  );
});

test('real prepared ecdict-v2 assets pass manifest, lookup, batch check, and spelling suggestions when present', async (t: TestContext) => {
  const publicRoot = resolve('apps/web/public');
  if (!existsSync(join(publicRoot, 'dictionary/ecdict-v2/manifest.json'))) {
    t.skip('apps/web/public/dictionary/ecdict-v2 is not prepared on disk');
    return;
  }
  const diskAssets: ImmutableDictionaryAssets = {
    async get(relativePath: string) {
      try {
        return {bytes: await readFile(join(publicRoot, relativePath))};
      } catch (cause) {
        if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return null;
        throw cause;
      }
    },
  };
  const manifestText = await readDictionaryAsset(diskAssets, 'manifest.json');
  assert.ok(manifestText.includes('"entry-tuples-v1"'));
  const checked = await checkDictionaryWords(diskAssets, ['hello', 'algorithm', 'algorithms', 'in', 'tba', 'asdf', 'abdfa', 'algoritm', 'experment']);
  assert.equal(checked.available, true);
  assert.deepEqual(checked.unknown, ['abdfa', 'algoritm', 'experment']);
  assert.deepEqual(checked.extended, ['tba', 'asdf']);
  const suggested = await suggestDictionaryWord(diskAssets, 'algoritm', 5);
  assert.equal(suggested.available, true);
  assert.ok(suggested.suggestions.some(item => item.word === 'algorithm'));
});
