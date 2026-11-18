/** Both original files.rs Unix atomic-open TOCTOU regressions. */
import {test} from 'node:test';
import {writeFile, mkdir, rm, rename, symlink, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {checkedFile, openFile} from '../../../../src/runtime-plugins/files.mts';
import {TempDir, failure} from './fixture.mts';
test('a_leaf_swapped_after_path_validation_cannot_be_opened_through_a_symlink', {skip: process.platform === 'win32'}, async () => {
  await using package_ = await TempDir.new(); await using outside = await TempDir.new(); await writeFile(join(package_.path, 'entry.js'), 'original'); await writeFile(join(outside.path, 'secret.js'), 'outside');
  const root = await realpath(package_.path); await checkedFile(package_.path, root, 'entry.js'); await rm(join(package_.path, 'entry.js')); await symlink(join(outside.path, 'secret.js'), join(package_.path, 'entry.js'));
  await failure(openFile(root, 'entry.js'), 'runtime_plugin_resource_unsupported');
});
test('an_ancestor_swapped_after_path_validation_cannot_redirect_the_open', {skip: process.platform === 'win32'}, async () => {
  await using package_ = await TempDir.new(); await using outside = await TempDir.new(); await mkdir(join(package_.path, 'assets')); await writeFile(join(package_.path, 'assets/chunk.js'), 'original'); await writeFile(join(outside.path, 'chunk.js'), 'outside');
  const root = await realpath(package_.path); await checkedFile(package_.path, root, 'assets/chunk.js'); await rename(join(package_.path, 'assets'), join(package_.path, 'original-assets')); await symlink(outside.path, join(package_.path, 'assets'));
  await failure(openFile(root, 'assets/chunk.js'), 'runtime_plugin_resource_unsupported');
});
