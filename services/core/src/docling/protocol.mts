import { readFile } from 'node:fs/promises';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {toU64} from '@research-assistant/workbench-backend-sdk/integers';
import { PROTOCOL_VERSION, SERVICE_REVISION, SOURCE_ENGINE_VERSION } from '@research-assistant/docling-service/model-resources';
import { DoclingError } from './error.mts';

export { PROTOCOL_VERSION };
export const SCHEMA_VERSION = 1;
export const STATUS_PATH = '/local-service/v1/status';
export const LEASE_HEADER = 'X-Docling-Lease-Id';

export interface RegistryRecord {
  schemaVersion: number; protocolVersion: number; serviceInstanceId: string; state: string;
  httpBaseUrl: string; websocketUrl: string; pid: number; startedAt: string;
  wrapperVersion: string; doclingServeVersion: string; heartbeatIntervalMs: bigint;
  leaseTimeoutMs: bigint; idleShutdownMs: bigint; modelIdentity: string | null; precision: string | null;
}
export interface DaemonStatus {
  serviceRevision: number; schemaVersion: number; protocolVersion: number;
  serviceInstanceId: string; state: string; modelIdentity: string | null; precision: string | null;
  activeClientCount: number | null; activeRequestCount: number | null;
}
export interface LeaseHello { type: string; protocolVersion: number; clientId: string }
export interface LeaseGranted {
  type: string; leaseId: string; serviceInstanceId: string; heartbeatIntervalMs: bigint;
  leaseTimeoutMs: bigint; activeClientCount: number; activeRequestCount: number | null;
}
export interface LeaseHeartbeat { type: string; leaseId: string }
export interface LeaseHeartbeatAck {
  type: string; leaseId: string; activeClientCount: number | null; activeRequestCount: number | null;
}

const stringField = {shape: {kind: 'string'}} as const;
const countField = {shape: {kind: 'u32'}} as const;
const durationField = {shape: {kind: 'u64'}} as const;
const optionalStringField = {shape: {kind: 'option', item: {kind: 'string'}}} as const;
const optionalCountField = {shape: {kind: 'option', item: {kind: 'u32'}}} as const;
/** Exact original Serde field contracts; unknown fields remain allowed, known duplicate fields do not. */
export const RegistryRecordSerde = defineSerde<RegistryRecord>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: countField, protocolVersion: countField, serviceInstanceId: stringField, state: stringField,
  httpBaseUrl: stringField, websocketUrl: stringField, pid: countField, startedAt: stringField,
  wrapperVersion: stringField, doclingServeVersion: stringField, heartbeatIntervalMs: durationField,
  leaseTimeoutMs: durationField, idleShutdownMs: durationField, modelIdentity: optionalStringField, precision: optionalStringField,
}});
export const DaemonStatusSerde = defineSerde<DaemonStatus>({kind: 'struct', denyUnknown: false, fields: {
  serviceRevision: {...countField, default: 0}, schemaVersion: countField, protocolVersion: countField,
  serviceInstanceId: stringField, state: stringField, modelIdentity: optionalStringField, precision: optionalStringField,
  activeClientCount: optionalCountField, activeRequestCount: optionalCountField,
}});
export const LeaseGrantedSerde = defineSerde<LeaseGranted>({kind: 'struct', denyUnknown: false, fields: {
  type: stringField, leaseId: stringField, serviceInstanceId: stringField,
  heartbeatIntervalMs: durationField, leaseTimeoutMs: durationField,
  activeClientCount: {...countField, default: 1}, activeRequestCount: optionalCountField,
}});
export const LeaseHeartbeatAckSerde = defineSerde<LeaseHeartbeatAck>({kind: 'struct', denyUnknown: false, fields: {
  type: stringField, leaseId: stringField, activeClientCount: optionalCountField, activeRequestCount: optionalCountField,
}});

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('expected an object');
  return value as Record<string, unknown>;
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new TypeError(`invalid string field ${field}`);
  return value;
}
function integer(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new TypeError(`invalid unsigned integer field ${field}`);
  }
  return value;
}
function optionalText(value: unknown, field: string): string | null { return value == null ? null : text(value, field); }
function optionalCount(value: unknown, field: string): number | null { return value == null ? null : integer(value, field, 0xffff_ffff); }
function duration(value: unknown, field: string): bigint {
  if (typeof value !== 'bigint' && typeof value !== 'number') throw new TypeError(`invalid unsigned integer field ${field}`);
  return toU64(value);
}

export function decodeRegistry(value: unknown): RegistryRecord {
  const row = object(value);
  return {
    schemaVersion: integer(row.schemaVersion, 'schemaVersion', 0xffff_ffff),
    protocolVersion: integer(row.protocolVersion, 'protocolVersion', 0xffff_ffff),
    serviceInstanceId: text(row.serviceInstanceId, 'serviceInstanceId'), state: text(row.state, 'state'),
    httpBaseUrl: text(row.httpBaseUrl, 'httpBaseUrl'), websocketUrl: text(row.websocketUrl, 'websocketUrl'),
    pid: integer(row.pid, 'pid', 0xffff_ffff), startedAt: text(row.startedAt, 'startedAt'),
    wrapperVersion: text(row.wrapperVersion, 'wrapperVersion'), doclingServeVersion: text(row.doclingServeVersion, 'doclingServeVersion'),
    heartbeatIntervalMs: duration(row.heartbeatIntervalMs, 'heartbeatIntervalMs'),
    leaseTimeoutMs: duration(row.leaseTimeoutMs, 'leaseTimeoutMs'), idleShutdownMs: duration(row.idleShutdownMs, 'idleShutdownMs'),
    modelIdentity: optionalText(row.modelIdentity, 'modelIdentity'), precision: optionalText(row.precision, 'precision'),
  };
}
export function decodeStatus(value: unknown): DaemonStatus {
  const row = object(value);
  return {
    serviceRevision: row.serviceRevision === undefined ? 0 : integer(row.serviceRevision, 'serviceRevision', 0xffff_ffff),
    schemaVersion: integer(row.schemaVersion, 'schemaVersion', 0xffff_ffff),
    protocolVersion: integer(row.protocolVersion, 'protocolVersion', 0xffff_ffff),
    serviceInstanceId: text(row.serviceInstanceId, 'serviceInstanceId'), state: text(row.state, 'state'),
    modelIdentity: optionalText(row.modelIdentity, 'modelIdentity'), precision: optionalText(row.precision, 'precision'),
    activeClientCount: optionalCount(row.activeClientCount, 'activeClientCount'), activeRequestCount: optionalCount(row.activeRequestCount, 'activeRequestCount'),
  };
}
export function decodeLeaseGranted(value: unknown): LeaseGranted {
  const row = object(value);
  return {
    type: text(row.type, 'type'), leaseId: text(row.leaseId, 'leaseId'), serviceInstanceId: text(row.serviceInstanceId, 'serviceInstanceId'),
    heartbeatIntervalMs: duration(row.heartbeatIntervalMs, 'heartbeatIntervalMs'), leaseTimeoutMs: duration(row.leaseTimeoutMs, 'leaseTimeoutMs'),
    activeClientCount: row.activeClientCount === undefined ? 1 : integer(row.activeClientCount, 'activeClientCount', 0xffff_ffff),
    activeRequestCount: optionalCount(row.activeRequestCount, 'activeRequestCount'),
  };
}
export function decodeHeartbeatAck(value: unknown): LeaseHeartbeatAck {
  const row = object(value);
  return {
    type: text(row.type, 'type'), leaseId: text(row.leaseId, 'leaseId'),
    activeClientCount: optionalCount(row.activeClientCount, 'activeClientCount'), activeRequestCount: optionalCount(row.activeRequestCount, 'activeRequestCount'),
  };
}

export async function readRegistry(path: string): Promise<RegistryRecord | null> {
  let bytes: Buffer;
  try { bytes = await readFile(path); }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return null;
    throw new DoclingError('File', String(cause), { cause });
  }
  try { return RegistryRecordSerde.decode(bytes); }
  catch (cause) { throw new DoclingError('InvalidRegistry', String(cause), { cause }); }
}

export function validateRegistry(record: RegistryRecord): void {
  if (record.schemaVersion !== SCHEMA_VERSION || record.protocolVersion !== PROTOCOL_VERSION) {
    throw new DoclingError('Incompatible', `registry schema/protocol 为 ${record.schemaVersion}/${record.protocolVersion}，当前仅支持 ${SCHEMA_VERSION}/${PROTOCOL_VERSION}`);
  }
  if (record.state !== 'ready') throw new DoclingError('Unresponsive', `Docling daemon 当前状态为 ${record.state}`);
  validateLoopbackUrl(record.httpBaseUrl, 'http');
  validateLoopbackUrl(record.websocketUrl, 'ws');
  if (!record.serviceInstanceId.trim() || record.heartbeatIntervalMs === 0n || record.leaseTimeoutMs <= record.heartbeatIntervalMs) {
    throw new DoclingError('InvalidRegistry', 'registry 缺少有效实例或 heartbeat 参数');
  }
}
export function validateStatus(record: RegistryRecord, status: DaemonStatus): void {
  if (status.serviceRevision !== SERVICE_REVISION) {
    throw new DoclingError('Incompatible', `Docling 服务能力修订不兼容（当前 ${status.serviceRevision}，需要 ${SERVICE_REVISION}）；请重新构建 Docling 程序后手动连接`);
  }
  if (status.schemaVersion !== SCHEMA_VERSION || status.protocolVersion !== PROTOCOL_VERSION) throw new DoclingError('Incompatible', 'Docling daemon 协议版本不兼容');
  if (status.serviceInstanceId !== record.serviceInstanceId || status.state !== 'ready') throw new DoclingError('Unresponsive', 'Docling daemon 身份或状态与 registry 不一致');
}
function validateLoopbackUrl(value: string, expectedScheme: string): void {
  let url: URL;
  try { url = new URL(value); }
  catch (cause) { throw new DoclingError('InvalidRegistry', String(cause), { cause }); }
  if (url.protocol !== `${expectedScheme}:` || url.hostname !== '127.0.0.1' || !url.port) {
    throw new DoclingError('InvalidRegistry', `服务地址必须使用 ${expectedScheme} 并绑定 127.0.0.1`);
  }
}
export function validateModelIdentity(record: RegistryRecord, status: DaemonStatus, expected: string): void {
  if (record.modelIdentity !== expected || status.modelIdentity !== expected || record.precision !== 'fp32' || status.precision !== 'fp32' || record.doclingServeVersion !== SOURCE_ENGINE_VERSION) {
    throw new DoclingError('Incompatible', 'Docling 引擎、模型身份或精度不匹配');
  }
}
