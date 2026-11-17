// Original core/ai/paper_generation.rs: prepare selected sources before admitting a conversation turn.
import type {AppStore} from '../storage/app-store.mts';
import {AiError} from './error.mts';
export async function prepareSources(store: AppStore, paper: string, files: readonly string[]): Promise<void> {
  if (files.length === 0 || files.length > 8) throw new AiError('InvalidInput', '请选择 1–8 个来源文件');
  const preparation = store.doclingPreparation(); if (preparation === undefined) throw new AiError('InvalidInput', '文档解析服务尚未初始化，无法启动文献生成任务');
  for (const file of files) {
    let run;
    try {run = await preparation.ensure(store, paper, file);} catch (cause) {throw new AiError('InvalidInput', `来源文件 ${file} 准备失败：${cause instanceof Error ? cause.message : String(cause)}`);}
    if (!['success', 'partial_success'].includes(run.summary.parseStatus) || run.jsonContent == null) throw new AiError('InvalidInput', `来源文件 ${file} 解析失败：${run.summary.errorMessage ?? '没有可用的结构化内容'}`);
  }
}
