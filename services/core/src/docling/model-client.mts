import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { DoclingError } from './error.mts';

/** Original model_client: no proxy, no redirects, 10s connect, bounded full response. */
export function modelRequest(url: URL, timeoutMs = 1_800_000): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url);
    const timeout = setTimeout(() => request.destroy(new Error('model request timeout')), timeoutMs);
    const connecting = setTimeout(() => request.destroy(new Error('model connection timeout')), 10_000);
    const cleanup = (): void => { clearTimeout(timeout); clearTimeout(connecting); };
    request.once('socket', socket => {
      if (!socket.connecting) clearTimeout(connecting);
      else socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => clearTimeout(connecting));
    });
    request.once('error', cause => { cleanup(); reject(new DoclingError('Request', cause.message, { cause })); });
    request.once('response', response => {
      clearTimeout(connecting);
      response.once('end', cleanup); response.once('close', cleanup);
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        const error = new DoclingError('Request', `HTTP ${response.statusCode ?? 'unknown'}`);
        response.destroy(error); cleanup(); reject(error); return;
      }
      resolve(response);
    });
    request.end();
  });
}
