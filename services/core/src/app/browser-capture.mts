// Generic loopback browser-capture dispatch via PluginDataService.
import {createHash, randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/index.mts';
import {BrowserConnector, CaptureRequest, type ConnectorApplication, type CaptureHandler} from '../browser-connector/index.mts';
import type {PluginDataService} from '../plugin-data/service.mts';
import {PluginDataError} from '../plugin-data/errors.mts';
import {registerStagedPayload} from '../plugin-data/participants/core-content.mts';

export const CONNECTOR_CAPTURE_CAPABILITY = 'connector.capture';

interface CaptureProvider {
  readonly packageKey: string;
  readonly operation: string;
}

class ConnectorDispatchFailure extends Error {
  constructor(
    private readonly codeValue: string,
    message: string,
    private readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'ConnectorDispatchFailure';
  }
  status(): number {return this.httpStatus;}
  response(): JsonValue {return {error: this.codeValue, message: this.message};}
}

function statusForErrorCode(code: string): number {
  switch (code) {
    case 'invalid_input': return 400;
    case 'not_found': return 404;
    case 'capture_conflict':
    case 'conflict': return 409;
    case 'unsupported': return 501;
    case 'unavailable':
    case 'plugin_data_stopping':
    case 'plugin_data_unavailable': return 503;
    default: return 500;
  }
}

export function resolveCaptureProvider(store: AppStore): CaptureProvider | Error | null {
  const matches: CaptureProvider[] = [];
  for (const data of store.pluginDataDeclarations()) {
    for (const operation of data.operations.values()) {
      if (operation.capability === CONNECTOR_CAPTURE_CAPABILITY && operation.access === 'write') {
        matches.push({packageKey: data.packageKey, operation: operation.name});
      }
    }
  }
  if (matches.length === 0) return null;
  if (matches.length > 1) return new Error('浏览器采集有多个提供方，未启用。');
  return matches[0]!;
}

export function createPluginCaptureHandler(
  pluginData: Pick<PluginDataService, 'run'>,
  provider: CaptureProvider,
): CaptureHandler {
  return async (_store: AppStore, scope: string, request: CaptureRequest): Promise<JsonValue> => {
    const hasBinary = request.bytes.length > 0;
    const staged = hasBinary ? registerStagedPayload(provider.packageKey, request.bytes) : null;
    try {
      const binary = staged === null ? null : {
        byteSize: request.bytes.length,
        startsWithPdf: request.bytes.subarray(0, 5).equals(Buffer.from('%PDF-')),
        sha256: createHash('sha256').update(request.bytes).digest('hex'),
        stagingToken: staged.token,
      };
      const payloadJson = request.payload === null
        ? null
        : Buffer.from(encodeCanonicalJsonValue(request.payload)).toString('utf8');
      const metadataJson = request.metadata === null
        ? null
        : Buffer.from(encodeCanonicalJsonValue(request.metadata)).toString('utf8');
      return await pluginData.run({
        packageKey: provider.packageKey,
        capability: CONNECTOR_CAPTURE_CAPABILITY,
        operation: provider.operation,
        requestId: randomUUID(),
        payload: {
          route: request.route,
          scope,
          payloadJson,
          sessionId: request.sessionId,
          metadataJson,
          binary,
        },
      });
    } catch (cause) {
      if (cause instanceof PluginDataError) {
        const code = cause.code === 'conflict' ? 'capture_conflict' : cause.code;
        throw new ConnectorDispatchFailure(code, cause.message, statusForErrorCode(code));
      }
      throw new ConnectorDispatchFailure('storage_error', 'Browser capture could not be stored', 500);
    } finally {
      staged?.release();
    }
  };
}

export async function start(
  app: ConnectorApplication,
  store: AppStore,
  pluginData?: Pick<PluginDataService, 'run'>,
): Promise<BrowserConnector> {
  const provider = resolveCaptureProvider(store);
  let handler: CaptureHandler | Error;
  if (pluginData === undefined || provider === null) {
    handler = new Error('当前工作台组合未启用浏览器采集。');
  } else if (provider instanceof Error) {
    handler = provider;
  } else {
    handler = createPluginCaptureHandler(pluginData, provider);
  }
  return BrowserConnector.start(app, store, handler);
}
