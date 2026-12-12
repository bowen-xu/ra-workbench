// One process/boot execution owner per exact user decision; definitive failures remain definitive.
import { createHash } from 'node:crypto';
import type { AppStore } from '../../storage/index.mts';
import * as decisions from './decisions.mts';
import type { Decision, Receipt } from './decisions.mts';
import { TEXT_SQL } from './original-sql.mts';
import { errorText } from './json.mts';

export class Failure extends Error {
  constructor(readonly status: 'unknown' | 'failed', message: string) {
    super(message);
  }
  toJSON() {
    return { status: this.status, message: this.message };
  }
}
export const unknown = (message: unknown) => new Failure('unknown', errorText(message));
export const failed = (message: unknown) => new Failure('failed', errorText(message));

export function alive(pid: number) {
  if (process.platform === 'win32')
    return true;
  if (pid === 0 || pid > 2147483647)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export async function run(store: AppStore, request: Decision): Promise<Receipt> {
  let fingerprint: string;
  try {
    fingerprint = createHash('sha256').update(decisions.DecisionSerde.encode(request)).digest('hex');
  } catch (cause) {
    throw unknown(cause);
  }
  let connection;
  try {
    connection = await store.connection();
  } catch (cause) {
    throw unknown(cause);
  }
  try {
    try {
      await connection.raw.exec('begin immediate');
      const existing = await decisions.existing(connection.raw, request);
      if (existing !== null) {
        await connection.raw.exec('rollback');
        return existing;
      }
      const sql = TEXT_SQL['decision_requests.rs:run'];
      const row = await connection.raw.get(sql[0], [request.requestId]);
      if (row) {
        if (row.input_sha256 !== fingerprint) {
          throw failed('request identity belongs to another decision');
        }
        if (row.state === 'failed')
          throw failed(row.error ?? 'original decision failed');
        const pid = Number(row.owner_pid);
        if (!Number.isInteger(pid) || pid < 0 || pid > 4294967295) {
          throw new Error('invalid decision owner pid');
        }
        if (row.state === 'complete' || row.owner_boot === store.textPatchBoot() || alive(pid)) {
          throw unknown('original decision is still running or requires result recovery');
        }
        await connection.raw.run(sql[1], [request.requestId, store.textPatchBoot(), process.pid]);
      } else {
        await connection.raw.run(sql[2], [
          request.requestId,
          request.conversationId,
          fingerprint,
          store.textPatchBoot(),
          process.pid,
        ]);
      }
      await connection.raw.exec('commit');
    } catch (cause) {
      try {
        await connection.raw.exec('rollback');
      } catch { }
      throw cause instanceof Failure ? cause : unknown(cause);
    }
  } finally {
    await connection.close();
  }
  let resultError: string | null = null;
  try {
    await decisions.execute(store, structuredClone(request));
  } catch (cause) {
    resultError = errorText(cause);
  }
  let db;
  try {
    db = await store.connection();
  } catch (cause) {
    throw unknown(cause);
  }
  try {
    let receipt;
    try {
      receipt = await decisions.existing(db.raw, request);
    } catch (cause) {
      throw unknown(cause);
    }
    const sql = TEXT_SQL['decision_requests.rs:run'];
    if (receipt !== null) {
      try {
        await db.raw.run(sql[3], [request.requestId]);
      } catch (cause) {
        throw unknown(cause);
      }
      return receipt;
    }
    const error = resultError ?? 'decision completion did not retain its receipt';
    try {
      await db.raw.run(sql[4], [request.requestId, error]);
    } catch (cause) {
      throw unknown(cause);
    }
    throw failed(error);
  } finally {
    await db.close();
  }
}
