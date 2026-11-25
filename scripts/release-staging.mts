import {cp, lstat, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createUpdaterManifest, type UpdaterManifest, type UpdaterTarget} from './updater-manifest.mts';
import {inspectReleaseArtifacts, verifyReleaseDownloads, type ReleaseInspection} from './release-artifacts.mts';

export interface StageSignedReleaseInput {
  readonly outputDirectory: string;
  readonly version: string;
  readonly archive: string;
  readonly signature: string;
  readonly installer: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly target: UpdaterTarget;
  readonly pubDate?: string;
  readonly notes?: string;
}

export interface StagedSignedRelease {
  readonly manifest: UpdaterManifest;
  readonly inspection: ReleaseInspection;
  readonly releaseArchive: string;
  readonly releaseSignature: string;
  readonly releaseInstaller: string;
  readonly labelInstaller: string;
}

async function regularFile(filename: string): Promise<void> {
  const metadata = await lstat(filename);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`RELEASE_SOURCE_INVALID: ${filename}`);
  if (metadata.size === 0) throw new Error(`RELEASE_SOURCE_EMPTY: ${filename}`);
}

/** Stage an already signed archive and verify the complete local feed. */
export async function stageSignedRelease(input: StageSignedReleaseInput): Promise<StagedSignedRelease> {
  await Promise.all([regularFile(input.archive), regularFile(input.signature), regularFile(input.installer)]);
  const root = path.resolve(input.outputDirectory), release = path.join(root, 'releases', input.version);
  const label = path.join(root, input.label);
  await Promise.all([mkdir(release, {recursive: true}), mkdir(label, {recursive: true})]);
  const archiveName = path.basename(input.archive), installerName = path.basename(input.installer);
  const releaseArchive = path.join(release, archiveName), releaseSignature = `${releaseArchive}.sig`;
  const releaseInstaller = path.join(release, installerName), labelInstaller = path.join(label, installerName);
  await Promise.all([
    cp(input.archive, releaseArchive),
    cp(input.signature, releaseSignature),
    cp(input.installer, releaseInstaller),
    cp(input.installer, labelInstaller),
  ]);
  const signature = (await readFile(input.signature, 'utf8')).trim();
  const manifest = createUpdaterManifest({version: input.version, archiveFilename: archiveName, signature,
    baseUrl: input.baseUrl, target: input.target, pubDate: input.pubDate, notes: input.notes});
  await writeFile(path.join(root, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {flag: 'wx'});
  const architecture = input.target === 'darwin-aarch64' ? 'arm64' : 'x64';
  let inspection: ReleaseInspection;
  try {
    inspection = await inspectReleaseArtifacts(root, input.version, input.label, architecture);
    await verifyReleaseDownloads(root, inspection);
  } catch (cause) {
    throw new Error(`RELEASE_STAGING_VERIFICATION_FAILED: ${cause instanceof Error ? cause.message : String(cause)}`, {cause});
  }
  return {manifest, inspection, releaseArchive, releaseSignature, releaseInstaller, labelInstaller};
}
