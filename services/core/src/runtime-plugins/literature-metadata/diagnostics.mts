// Original metadata/diagnostics.rs. Public diagnostics retain safe original cause and commit observations.
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import type {MetadataFailure} from './outcome.mts';
export function native(failure: MetadataFailure): NativeHostError {
  const problem = failure.problem; let code: string, message: string;
  switch (problem.kind) {
    case 'domain': switch (problem.diagnostic.kind) {case 'unsupportedType': code = 'invalid_input'; message = '不支持的文献类型：' + problem.diagnostic.itemType; break; case 'emptyTitle': code = 'invalid_input'; message = '标题不能为空'; break; case 'invalidFields': code = 'invalid_input'; message = '元数据确认字段无效：' + problem.diagnostic.reason; break; case 'notFound': code = 'not_found'; message = '找不到文献或附件'; break;} break;
    case 'connector': code = 'connector_error'; message = 'DOI 元数据请求失败：' + problem.diagnostic; break;
    case 'data': if (problem.diagnostic.code === 'plugin_data_snapshot_changed') {code = problem.diagnostic.code; message = problem.diagnostic.message;} else {code = 'storage_error'; message = '文献数据库操作失败：' + problem.diagnostic.safeCause;} break;
    case 'database': code = 'storage_error'; message = `文献数据库操作失败：${problem.diagnostic}`; break;
    case 'binding': code = 'plugin_host_response_mismatch'; message = '元数据准备与本次请求不匹配。'; break;
    case 'owner': code = 'storage_error'; message = '元数据数据库操作未完成。'; break;
  }
  if (failure.outcome.state === 'unknown') message = '元数据操作结果未知，禁止自动重试。' + message;
  const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); if (problem.kind === 'data') error.dataError = problem.diagnostic; error.literatureMetadata = failure; return error;
}
