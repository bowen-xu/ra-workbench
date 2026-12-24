import {createReadStream} from 'node:fs';
import {lstat, realpath} from 'node:fs/promises';
import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {scanMarket} from '../services/core/src/runtime-plugins/market/archives.mts';

const TYPES: Readonly<Record<string, string>> = {'.json': 'application/json; charset=utf-8', '.rax': 'application/zip', '.dmg': 'application/x-apple-diskimage',
  '.gz': 'application/gzip', '.sig': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8'};

/** The release directory passed by the parent repository, or this project's own. */
export function releaseDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(environment.RESEARCH_ASSISTANT_RELEASE_DIRECTORY ?? fileURLToPath(new URL('../dist', import.meta.url)));
}
/** A regular file inside the served root. Hidden names and links are not served. */
async function servedFile(root: string, pathname: string): Promise<{readonly file: string; readonly bytes: number} | undefined> {
  let relative: string;
  try {relative = decodeURIComponent(pathname).replace(/^\/+/u, '');} catch {return undefined;}
  const segments = relative.split('/');
  if (segments.some(segment => segment === '' || segment === '..' || segment.startsWith('.') || segment.includes('\\') || segment.includes('\0'))) return undefined;
  const file = path.join(root, ...segments);
  try {
    const info = await lstat(file);
    if (!info.isFile() || !(await realpath(file)).startsWith(await realpath(root) + path.sep)) return undefined;
    return {file, bytes: info.size};
  } catch {return undefined;}
}
/** Serves application updates and, below `/plugins/`, the plugin market. */
export function createReleaseServer(root: string): Server {
  async function respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number) => {response.writeHead(status, {'cache-control': 'no-store'}); response.end();};
    if (request.method !== 'GET' && request.method !== 'HEAD') {response.setHeader('allow', 'GET, HEAD'); return reply(405);}
    let pathname: string;
    try {pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;} catch {return reply(400);}
    if (pathname === '/plugins/index.json') {
      // Read for every request, so a new build is offered at once.
      let body: Buffer;
      try {body = Buffer.from(JSON.stringify(await scanMarket(path.join(root, 'plugins'))));}
      catch (cause) {console.error(`[market] ${cause instanceof Error ? cause.message : String(cause)}`); return reply(500);}
      response.writeHead(200, {'content-type': TYPES['.json'], 'content-length': body.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    const served = await servedFile(root, pathname);
    if (!served) return reply(404);
    response.writeHead(200, {'content-type': TYPES[path.extname(served.file)] ?? 'application/octet-stream', 'content-length': served.bytes,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
    if (request.method === 'HEAD') {response.end(); return;}
    createReadStream(served.file).on('error', () => response.destroy()).pipe(response);
  }
  return createServer((request, response) => {
    respond(request, response).catch(() => {if (response.headersSent) response.destroy(); else {response.writeHead(500); response.end();}});
  });
}

if (process.argv[1] !== undefined && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  const root = releaseDirectory(), port = Number(process.env.RELEASE_PORT ?? 4174), server = createReleaseServer(root);
  server.once('error', cause => {console.error(cause.message); process.exitCode = 1;});
  server.listen(port, '127.0.0.1', () => console.log(`Update service: http://127.0.0.1:${port}/latest.json\nPlugin market: http://127.0.0.1:${port}/plugins/index.json\nOffline dictionary: http://127.0.0.1:${port}/dictionary/ecdict-v3/latest.json (legacy: /dictionary/ecdict-v2/latest.json)\nServing ${root}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {server.close(() => process.exit(0)); server.closeAllConnections();});
}
