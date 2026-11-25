import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {readFile, readdir, stat} from 'node:fs/promises';
import {once} from 'node:events';
import path from 'node:path';
import {readUpdaterManifest, validateUpdaterManifest, type UpdaterManifest, type UpdaterTarget} from './updater-manifest.mts';

export interface ReleaseArtifact {readonly path: string; readonly sizeBytes: number; readonly sha256: string}
export interface ReleaseInspection {
  readonly archive: string;
  readonly installer: string;
  readonly manifest: UpdaterManifest;
  readonly platformKey: UpdaterTarget;
  readonly artifacts: readonly ReleaseArtifact[];
}

export async function fileDigest(filename: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

/** Walk a staged release without following symlinks or allowing loose apps. */
export async function walkRelease(directory: string): Promise<readonly string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`RELEASE_SYMLINK_FORBIDDEN: ${filename}`);
    if (entry.isDirectory()) {
      if (entry.name.endsWith('.app')) throw new Error(`RELEASE_LOOSE_APP: ${filename}`);
      result.push(...await walkRelease(filename));
    } else if (entry.isFile()) result.push(filename);
    else throw new Error(`RELEASE_ENTRY_INVALID: ${filename}`);
  }
  return result;
}

export async function inspectReleaseArtifacts(directory: string, version: string, label: string,
  architecture: 'arm64' | 'x64' = process.arch === 'arm64' ? 'arm64' : 'x64'): Promise<ReleaseInspection> {
  if (architecture !== 'arm64' && architecture !== 'x64') throw new Error('RELEASE_ARCHITECTURE_UNSUPPORTED');
  const root = path.resolve(directory), releaseDirectory = path.resolve(root, 'releases', version);
  const files = await walkRelease(root);
  const releaseFiles = files.filter(filename => filename.startsWith(`${releaseDirectory}${path.sep}`));
  const unique = (suffix: string): string => {
    const matches = releaseFiles.filter(filename => filename.endsWith(suffix));
    if (matches.length !== 1) throw new Error(`RELEASE_EXPECTED_ONE_${suffix.replaceAll('.', '_').toUpperCase()}`);
    return matches[0]!;
  };
  const archive = unique('.app.tar.gz'), signatureFile = unique('.app.tar.gz.sig'), installer = unique('.dmg');
  if (signatureFile !== `${archive}.sig`) throw new Error('RELEASE_SIGNATURE_ARCHIVE_MISMATCH');
  const platformKey: UpdaterTarget = architecture === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64';
  const manifest = await readUpdaterManifest(path.resolve(root, 'latest.json'), version, platformKey);
  const platform = manifest.platforms[platformKey], signature = (await readFile(signatureFile, 'utf8')).trim();
  const expectedUrl = `http://127.0.0.1:4174/releases/${encodeURIComponent(version)}/${encodeURIComponent(path.basename(archive))}`;
  if (platform.url !== expectedUrl || platform.signature !== signature) throw new Error('RELEASE_MANIFEST_ARTIFACT_MISMATCH');
  const labelInstaller = path.resolve(root, label, path.basename(installer));
  if (await fileDigest(labelInstaller) !== await fileDigest(installer)) throw new Error('RELEASE_LABEL_ARTIFACT_MISMATCH');
  const artifacts: ReleaseArtifact[] = [];
  for (const filename of files) {
    const sizeBytes = (await stat(filename)).size;
    if (!sizeBytes) throw new Error(`RELEASE_EMPTY_ARTIFACT: ${filename}`);
    artifacts.push({path: path.relative(root, filename), sizeBytes, sha256: await fileDigest(filename)});
  }
  return {archive, installer, manifest, platformKey, artifacts};
}

/** Serve and byte-verify every staged artifact against the inspection receipt. */
export async function verifyReleaseDownloads(directory: string, inspection: ReleaseInspection, port = 0): Promise<void> {
  const root = path.resolve(directory);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', `http://127.0.0.1:${port}`).pathname);
      const candidate = path.resolve(root, `.${pathname.startsWith('/') ? pathname : `/${pathname}`}`);
      if (!candidate.startsWith(root + path.sep)) {response.writeHead(403); response.end(); return;}
      const info = await stat(candidate); if (!info.isFile()) throw new Error('not-file');
      response.writeHead(200); createReadStream(candidate).pipe(response);
    } catch {response.writeHead(404); response.end();}
  });
  const listening = once(server, 'listening'); server.listen(port, '127.0.0.1'); await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('RELEASE_SERVER_ADDRESS_INVALID');
    const origin = `http://127.0.0.1:${address.port}`;
    const manifestResponse = await fetch(`${origin}/latest.json`, {signal: AbortSignal.timeout(15_000)});
    if (!manifestResponse.ok) throw new Error('RELEASE_MANIFEST_DOWNLOAD_MISMATCH');
    const servedManifest = validateUpdaterManifest(await manifestResponse.json(), inspection.manifest.version, inspection.platformKey);
    if (JSON.stringify(servedManifest) !== JSON.stringify(inspection.manifest)) throw new Error('RELEASE_MANIFEST_DOWNLOAD_MISMATCH');
    for (const artifact of inspection.artifacts) {
      const url = `${origin}/${artifact.path.split(path.sep).map(encodeURIComponent).join('/')}`;
      const response = await fetch(url, {signal: AbortSignal.timeout(120_000)});
      if (!response.ok || response.body === null) throw new Error(`RELEASE_ARTIFACT_DOWNLOAD_FAILED: ${artifact.path}`);
      const hash = createHash('sha256'); let size = 0;
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {hash.update(chunk); size += chunk.byteLength;}
      if (size !== artifact.sizeBytes || hash.digest('hex') !== artifact.sha256) throw new Error(`RELEASE_ARTIFACT_DOWNLOAD_MISMATCH: ${artifact.path}`);
    }
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
