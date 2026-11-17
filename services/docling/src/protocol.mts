import { PROTOCOL_VERSION, SERVICE_REVISION, SOURCE_ENGINE_VERSION } from "./model-resources.mts";
export interface RegistryRecord {
  schemaVersion: number; protocolVersion: number; serviceInstanceId: string; state: string;
  httpBaseUrl: string; websocketUrl: string; pid: number; startedAt: string;
  wrapperVersion: string; doclingServeVersion: string; heartbeatIntervalMs: number;
  leaseTimeoutMs: number; idleShutdownMs: number; modelIdentity?: string; precision?: string;
}
export interface DaemonStatus {
  schemaVersion: number; protocolVersion: number; serviceInstanceId: string; state: string;
  serviceRevision: number; modelIdentity?: string; precision?: string;
  activeClientCount?: number; activeRequestCount?: number;
}
export class DoclingError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
export function validateRegistry(record: RegistryRecord): void {
  if (record.schemaVersion !== 1 || record.protocolVersion !== PROTOCOL_VERSION) throw new DoclingError("incompatible", "协议版本不兼容");
  if (record.state !== "ready") throw new DoclingError("unresponsive", `Docling daemon 当前状态为 ${record.state}`);
  for (const [value, scheme] of [[record.httpBaseUrl, "http:"], [record.websocketUrl, "ws:"]]) {
    let url: URL;
    try { url = new URL(value ?? ""); } catch (cause) { throw new Error("invalid_registry", { cause }); }
    if (url.protocol !== scheme || url.hostname !== "127.0.0.1" || !url.port) throw new DoclingError("invalid_registry", "地址不匹配");
  }
  if (!record.serviceInstanceId.trim() || record.heartbeatIntervalMs === 0 || record.leaseTimeoutMs <= record.heartbeatIntervalMs) throw new DoclingError("invalid_registry", "registry 缺少有效实例或 heartbeat 参数");
}
export function validateStatus(record: RegistryRecord, status: DaemonStatus): void {
  if (status.serviceRevision !== SERVICE_REVISION || status.schemaVersion !== 1 || status.protocolVersion !== PROTOCOL_VERSION) throw new DoclingError("incompatible", "协议");
  if (status.serviceInstanceId !== record.serviceInstanceId || status.state !== "ready") throw new DoclingError("unresponsive", "Docling daemon 身份或状态与 registry 不一致");
}
export function validateModelIdentity(record: RegistryRecord, status: DaemonStatus, expected: string): void {
  if (record.modelIdentity !== expected || status.modelIdentity !== expected || record.precision !== "fp32" || status.precision !== "fp32" || record.doclingServeVersion !== SOURCE_ENGINE_VERSION) throw new DoclingError("incompatible", "Docling 引擎、模型身份或精度不匹配");
}
