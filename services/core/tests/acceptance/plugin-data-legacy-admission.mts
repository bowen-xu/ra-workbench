/** Read-only admission check against an explicitly supplied older Workbench
 * checkout. The supplied package is copied into a new disposable profile. */
import assert from 'node:assert/strict';
import {cp, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const workbench = process.env.RA_LEGACY_WORKBENCH;
const source = process.env.RA_PLUGIN_PACKAGE;
const expectedCode = process.env.RA_EXPECT_DECLARATION_ERROR;
if (!workbench || !path.isAbsolute(workbench) || !source || !path.isAbsolute(source) || !expectedCode)
  throw new Error('Set absolute RA_LEGACY_WORKBENCH and RA_PLUGIN_PACKAGE plus RA_EXPECT_DECLARATION_ERROR');
const oldModule = (relative: string) => pathToFileURL(path.join(workbench, 'services/core/src', relative)).href;
const {RuntimePluginCatalog} = await import(oldModule('runtime-plugins/index.mts')) as typeof import('../../src/runtime-plugins/index.mts');
const {PluginDataService} = await import(oldModule('plugin-data/service.mts')) as typeof import('../../src/plugin-data/service.mts');
const root = await mkdtemp(path.join(tmpdir(), 'ra-legacy-plugin-admission-'));
try {
  await cp(source, path.join(root, 'package'), {recursive: true});
  const catalog = new RuntimePluginCatalog(root);
  try {
    const listing = await catalog.discover();
    assert.equal(listing.packages.length, 1, 'the old workbench discovers the package');
    const service = new PluginDataService(catalog);
    try {
      await assert.rejects(service.declaration(listing.packages[0]!.packageKey), {code: expectedCode});
      console.log(JSON.stringify({status: 'passed', rejected: expectedCode}));
    } finally {await service.shutdown();}
  } finally {await catalog[Symbol.asyncDispose]();}
} finally {await rm(root, {recursive: true, force: true});}
