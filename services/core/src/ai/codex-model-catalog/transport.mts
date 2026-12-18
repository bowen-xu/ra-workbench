// Original core/ai/codex_model_catalog/transport.rs, Workbench c54f796.
import type { ChatGptLease } from '../../agent/authentication/index.mts';
import { AiError } from '../error.mts';
import { outboundFetch } from '../provider/system-proxy.mts';
import { CatalogModel, validate } from './model.mts';
import { MAX_BYTES, type CatalogCache } from './cache.mts';
import { MODELS_URL } from './index.mts';

export interface CatalogTransport {
  fetch(lease: ChatGptLease, previous: CatalogCache | null, version: string): Promise<readonly [CatalogModel[], string | null]>;
}

export class HttpCatalogTransport implements CatalogTransport {
  async fetch(lease: ChatGptLease, previous: CatalogCache | null, version: string): Promise<readonly [CatalogModel[], string | null]> {
    const cancellation = new AbortController();
    let revoked = false, timedOut = false;
    const onRevoked = () => {
      revoked = true;
      cancellation.abort();
    };
    const revokeOperation = lease.revoked(cancellation.signal);
    revokeOperation.then(onRevoked, () => { });
    const timer = setTimeout(() => {
      timedOut = true;
      cancellation.abort();
    }, 10000);
    try {
      const url = new URL(MODELS_URL);
      url.searchParams.set('client_version', version);
      const headers = new Headers({ originator: 'research_assistant' });
      if (previous?.etag) {
        try {
          headers.set('if-none-match', previous.etag);
        } catch { }
      }
      let request = new Request(url, {
        headers,
        redirect: 'manual',
        signal: cancellation.signal,
      });
      try {
        lease.authorizeCatalog(request, version);
      } catch {
        throw new AiError('Provider', 'authentication');
      }
      let response;
      try {
        response = await outboundFetch(request);
      } catch {
        if (revoked)
          throw new AiError('Provider', 'authentication');
        if (timedOut)
          throw new AiError('Timeout');
        throw new AiError('TemporaryUnavailable');
      }
      if ([401, 403].includes(response.status)) {
        throw new AiError('Provider', 'authentication');
      }
      if (response.status === 304) {
        if (previous === null)
          throw new AiError('Provider', 'invalid_response');
        return [previous.models, previous.etag];
      }
      if (!response.ok)
        throw new AiError('TemporaryUnavailable');
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) > MAX_BYTES) {
        throw new AiError('Provider', 'invalid_response');
      }
      const etagHeader = response.headers.get('etag');
      const etag = etagHeader !== null && Buffer.byteLength(etagHeader) <= 1024 ? etagHeader : null;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body!) {
        size += chunk.length;
        if (size > MAX_BYTES) {
          cancellation.abort();
          throw new AiError('Provider', 'invalid_response');
        }
        chunks.push(Buffer.from(chunk));
      }
      if (revoked)
        throw new AiError('Provider', 'authentication');
      if (timedOut)
        throw new AiError('Timeout');
      return [decodeModels(Buffer.concat(chunks)), etag];
    } finally {
      clearTimeout(timer);
      cancellation.abort();
      await revokeOperation.catch(() => { });
    }
  }
}

export function decodeModels(bytes: Buffer): CatalogModel[] {
  if (bytes.length > MAX_BYTES)
    throw new AiError('Provider', 'invalid_response');
  try {
    const raw = JSON.parse(bytes.toString('utf8'));
    const models = raw.models.map(CatalogModel.from);
    validate(models);
    return models;
  } catch {
    throw new AiError('Provider', 'invalid_response');
  }
}
