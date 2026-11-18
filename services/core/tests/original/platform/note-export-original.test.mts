/** Complete original note_export/{jobs,mod,pack}.rs test bodies; no process is started by source transfer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {NoteExportJobs, type ExportJob} from '../../../src/note-export/jobs.mts';
import {publish} from '../../../src/note-export/pack.mts';
import {waitRenderer} from '../../../src/note-export/index.mts';
import {temporaryDirectory} from './service-original-fixture.mts';
function job(): ExportJob {const jobs = new NoteExportJobs(), id = randomUUID(); jobs.begin(id); return jobs.get(id);}

test('cancellation_and_publication_have_one_winner_and_jobs_are_independent', () => {
  const jobs = new NoteExportJobs(), first = randomUUID(), second = randomUUID(); jobs.begin(first); jobs.begin(second);
  const a = jobs.get(first), b = jobs.get(second); assert.equal(a.cancel(), true); assert.equal(a.cancel(), false); assert.throws(() => a.beginPublish());
  b.claim(); assert.throws(() => b.claim()); b.beginPublish(); assert.equal(b.cancel(), false); jobs.release(first); jobs.release(second); assert.throws(() => jobs.get(first));
});
test('stopping_a_renderer_kills_and_reaps_the_real_child', {skip: process.platform === 'win32', timeout: 2000}, async t => {
  const jobs = new NoteExportJobs(), id = randomUUID(); jobs.begin(id); const current = jobs.get(id), child = spawn('/bin/sleep', ['60']);
  t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');});
  await new Promise<void>((resolve, reject) => {child.once('spawn', resolve); child.once('error', reject);}); assert.equal(jobs.cancel(id), true);
  await assert.rejects(waitRenderer(child, current), (cause: unknown) => cause instanceof Error && cause.message.includes('NOTE_EXPORT_CANCELLED'));
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});
test('stopped_or_invalid_exports_keep_the_old_destination_and_remove_staging_files', async t => {
  const root = await temporaryDirectory(t), source = path.join(root, 'private.pdf'), destination = path.join(root, 'chosen.pdf');
  await fs.writeFile(source, '%PDF-1.4 complete'); await fs.writeFile(destination, 'existing file'); const stopped = job(); assert.equal(stopped.cancel(), true);
  await assert.rejects(publish(source, destination, 'pdf', stopped), (cause: unknown) => cause instanceof Error && cause.message.includes('NOTE_EXPORT_CANCELLED'));
  assert.deepEqual(await fs.readFile(destination), Buffer.from('existing file')); await fs.writeFile(source, 'invalid'); await assert.rejects(publish(source, destination, 'pdf', job()));
  assert.deepEqual(await fs.readFile(destination), Buffer.from('existing file')); assert.equal((await fs.readdir(root)).length, 2);
});
test('complete_output_replaces_only_the_selected_file', async t => {
  const root = await temporaryDirectory(t), source = path.join(root, 'private.html'), destination = path.join(root, 'chosen.html');
  await fs.writeFile(source, '<!doctype html><p>new</p>'); await fs.writeFile(destination, 'old'); await publish(source, destination, 'html', job());
  assert.deepEqual(await fs.readFile(destination), await fs.readFile(source)); assert.equal((await fs.readdir(root)).length, 2);
});
test('replacement_does_not_follow_a_destination_symlink', {skip: process.platform === 'win32'}, async t => {
  const root = await temporaryDirectory(t), source = path.join(root, 'private.pdf'), destination = path.join(root, 'chosen.pdf'), other = path.join(root, 'other.pdf');
  await fs.writeFile(source, '%PDF-1.4 complete'); await fs.writeFile(other, 'untouched'); await fs.symlink(other, destination); await publish(source, destination, 'pdf', job());
  assert.deepEqual(await fs.readFile(other), Buffer.from('untouched')); assert.equal((await fs.lstat(destination)).isSymbolicLink(), false);
});
