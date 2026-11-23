import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)), 'dist');
const port = Number(process.env.RELEASE_PORT ?? 4174);
const server = createServer(async (request, response) => {
  const relative = decodeURIComponent(new URL(request.url ?? '/', `http://127.0.0.1:${port}`).pathname).replace(/^\/+/, '');
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) { response.writeHead(403); response.end(); return; }
  try { const info = await stat(file); if (!info.isFile()) throw new Error('not file'); response.writeHead(200); createReadStream(file).pipe(response); }
  catch { response.writeHead(404); response.end(); }
});
server.listen(port, '127.0.0.1', () => console.log(`Release server listening at http://127.0.0.1:${port}`));
process.once('SIGINT', () => server.close(() => process.exit(0)));
