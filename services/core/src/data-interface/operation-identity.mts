import {createHash} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {SqlFunctions} from '../storage/sql-functions.mts';
export function register(connection: SqlFunctions): void {
  connection.function('data_journal_operation_id', {deterministic: true, innocuous: true, directOnly: false}, (conversation: unknown, batch: unknown) => {
    if (typeof conversation !== 'string' || typeof batch !== 'string') throw new Error('DATA_JOURNAL_IDENTITY_INVALID: expected non-nil UUID text');
    return journalOperationId(conversation, batch);
  });
}
export async function sqlReceiptExists(connection: Connection, operation: string): Promise<boolean> {
  const deployed = await connection.get("select exists(select 1 from sqlite_schema where type='table' and name='data_sql_operation_receipts') as present");
  if (deployed?.present !== 1) return false;
  return (await connection.get('select exists(select 1 from data_sql_operation_receipts where operation_id=?1) as present', operation))?.present === 1;
}
export function journalOperationId(conversation: string, batch: string): string {
  const namespace = uuidBytes(conversation);
  return uuidV5Bytes(namespace, uuidBytes(batch));
}
function uuidV5Bytes(namespace: Buffer, identity: Uint8Array): string {
  const bytes = createHash('sha1').update(namespace).update(identity).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 80;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function uuidBytes(text: string, allowNil = false): Buffer {
  const value = text.startsWith('urn:uuid:') ? text.slice(9) : text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1) : text;
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value)) {
    throw new Error('DATA_JOURNAL_IDENTITY_INVALID expected non-nil UUID text');
  }
  const bytes = Buffer.from(value.replaceAll('-', ''), 'hex');
  if (!allowNil && bytes.every(byte => byte === 0)) throw new Error('DATA_JOURNAL_IDENTITY_INVALID expected non-nil UUID text');
  return bytes;
}



export function parseUuid(text: string): string {
  const hex = uuidBytes(text).toString('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

export function uuidV5(namespace: string, name: Uint8Array): string {return uuidV5Bytes(uuidBytes(namespace, true), name);}

export function rawUuidBytes(value: string): Buffer {return uuidBytes(value, true);}
