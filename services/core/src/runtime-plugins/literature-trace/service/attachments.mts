// Docling attachment content-path lookup over the accepted attachment read grant.
import {traceError} from '../service-error.mts';
import {RuntimePluginError} from '../../index.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {LiteratureTraceService} from '../service.mts';
import {AttachmentFailure} from '../../literature-attachments/failure.mts';
import {AttachmentResources} from '../../literature-attachments/resources.mts';
import * as execution from '../../literature-attachments/execute.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import * as package_ from '../../native/package.mts';
const failure = traceError;
export async function doclingAttachmentPath(owner: LiteratureTraceService, db: Connection, key: string, contentDirectory: string, attachmentId: string): Promise<string> {
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw cause.package(key);}
  const packageValue = await package_.acceptAttachments(owner.catalog, key); let resources: AttachmentResources;
  try {resources = await AttachmentResources.loadContentPath(owner.catalog, packageValue);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw failure(cause.code, cause.message).package(key);}
  if (resources.packageKey() !== key) throw failure('plugin_host_response_mismatch', '附件资源不属于本次文献包。').package(key);
  try {return await execution.contentPath(db, contentDirectory, resources, attachmentId);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; throw cause.native().package(key);}
}
