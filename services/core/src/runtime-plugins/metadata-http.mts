// Original core/runtime_plugins/metadata_http.rs. Resolver and publisher share one environment-proxy client.
import {EnvHttpProxyAgent, fetch} from 'undici';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';

export interface MetadataHttpBody {
  readonly contentType: string;
  readonly body: string;
  readonly finalHttps: boolean;
}

export type MetadataHttpError =
  | {readonly kind: 'invalidResolver'; readonly cause: string}
  | {readonly kind: 'client'; readonly cause: string}
  | {readonly kind: 'send'; readonly cause: string}
  | {readonly kind: 'notFound'}
  | {readonly kind: 'status'; readonly status: number; readonly cause: string}
  | {readonly kind: 'tooLarge'; readonly status: number}
  | {readonly kind: 'read'; readonly status: number; readonly cause: string}
  | {readonly kind: 'utf8'; readonly status: number; readonly cause: string};

export class MetadataHttp implements AsyncDisposable {
  private readonly client = new EnvHttpProxyAgent({proxyTunnel: false});
  static new(): MetadataHttp {return new MetadataHttp();}
  async get(resolver: URL, accept: string, limit: number, signal?: AbortSignal): Promise<SerdeResult<MetadataHttpBody, MetadataHttpError>> {
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(new Error('request timed out')), 20_000);
    const cancel = () => abort.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    let response: Awaited<ReturnType<typeof fetch>> | undefined;
    try {
      let url = resolver;
      try {
        for (let redirects = 0;; redirects++) {
          response = await fetch(url, {dispatcher: this.client, redirect: 'manual', signal: abort.signal, headers: {Accept: accept, 'User-Agent': 'ResearchAssistant/0.1 (local desktop research tool)'}});
          const location = response.headers.get('location');
          if (![301, 302, 303, 307, 308].includes(response.status) || location === null) break;
          if (redirects >= 5) throw new Error('too many redirects');
          await response.body?.cancel(); url = new URL(location, url);
        }
      } catch (cause) {return {Err: {kind: 'send', cause: String(cause)}};}
      const header = response.headers.get('content-type') ?? '', status = response.status;
      // Original HeaderValue.to_str rejects non-ASCII bytes but permits HTAB.
      const contentType = /^[\t\x20-\x7e]*$/u.test(header) ? header : '';
      if (status === 404) return {Err: {kind: 'notFound'}};
      if (status >= 400 && status <= 599) return {Err: {kind: 'status', status, cause: `HTTP status ${status} for url (${url.href})`}};
      const rawLength = response.headers.get('content-length');
      if (rawLength !== null && /^[0-9]+$/u.test(rawLength) && BigInt(rawLength) > BigInt(limit)) return {Err: {kind: 'tooLarge', status}};
      // Preserve full-read then actual-length check, including chunked bodies.
      let bytes: Uint8Array; try {bytes = new Uint8Array(await response.arrayBuffer());} catch (cause) {return {Err: {kind: 'read', status, cause: String(cause)}};}
      if (bytes.length > limit) return {Err: {kind: 'tooLarge', status}};
      let body: string; try {body = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);} catch (cause) {return {Err: {kind: 'utf8', status, cause: `invalid utf-8: ${String(cause)}`}};}
      return {Ok: {contentType, body, finalHttps: url.protocol === 'https:'}};
    } finally {clearTimeout(timer); signal?.removeEventListener('abort', cancel); if (response?.body !== null && !response?.bodyUsed) await response?.body?.cancel().catch(() => {});}
  }
  [Symbol.asyncDispose](): Promise<void> {return this.client.close();}
}
