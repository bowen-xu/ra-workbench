/** Level 1 proof of the content store lock (`AppStore.contentIo`).
 *
 * Core's lock hierarchy is `L1 contentIo -> L2 SQL-free leaf locks -> L3
 * DatabaseGuard -> L4 plugin backend slot`. Code that runs inside an open
 * transaction (L3) must never wait for `contentIo`: a GC writer queued behind
 * its own reader would close an AB-BA cycle. Such code therefore receives a
 * `ContentAccessToken` that its caller obtained before the connection, instead
 * of calling `store.contentRead()` / `store.contentWrite()` itself. */
import type {Lease} from './synchronization.mts';

declare const CONTENT_ACCESS: unique symbol;

/** Branded, unforgeable proof that the caller holds the content lock. */
export interface ContentAccessToken {
  readonly [CONTENT_ACCESS]: 'read' | 'write';
}

/** A content lock lease that carries its own access token. */
export type ContentLease = Lease<ContentAccessToken>;

const live = new WeakSet<object>();

/** Issued only by `AppStore.contentRead` / `contentWrite`. The architecture gate
 * (`lock-hierarchy-gate.test`) refuses any other importer. */
export function issueContentLease(lease: Lease<void>, mode: 'read' | 'write'): ContentLease {
  const token = Object.freeze({mode}) as unknown as ContentAccessToken;
  live.add(token);
  const release = (): void => {live.delete(token); lease.release();};
  return {value: token, release, [Symbol.dispose]: release};
}

/** Refuses a token whose lease has already been released. */
export function assertContentAccess(token: ContentAccessToken): void {
  if (!live.has(token)) throw new Error('content_access_expired');
}
