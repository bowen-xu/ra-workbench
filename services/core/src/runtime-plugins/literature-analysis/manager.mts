// Original analysis/manager.rs. The lease owns exact cancellation registration until explicit disposal.
import {CancellationRegistry} from '../../agent/cancellation.mts';
import type {CancellationSignal} from '../../ai/provider/cancellation.mts';
import {AnalysisError} from './error.mts';
export class PaperAnalysisWorkflowManager {
  constructor(readonly registry = new CancellationRegistry(), readonly paperRequests = new Map<string, string>()) {}
  clone(): PaperAnalysisWorkflowManager {return new PaperAnalysisWorkflowManager(this.registry.clone(), this.paperRequests);}
  register(clientRequestId: string): PaperAnalysisWorkflowLease {
    if (trim(clientRequestId) === '' || Buffer.byteLength(clientRequestId) > 200) throw new AnalysisError('InvalidInput', '论文分析请求 ID 无效'); let signal;
    try {signal = this.registry.register(clientRequestId, false);} catch {throw new AnalysisError('InvalidInput', '该论文分析请求已启动或请求 ID 无效');}
    return new PaperAnalysisWorkflowLease(clientRequestId, this.clone(), signal, null);
  }
  registerForPaper(clientRequestId: string, paperId: string): PaperAnalysisWorkflowLease {
    if (trim(paperId) === '' || Buffer.byteLength(paperId) > 200) throw new AnalysisError('InvalidInput', '论文身份无效');
    // This original critical section has no await. All clones share the same map.
    if (this.paperRequests.has(paperId)) throw new AnalysisError('InvalidInput', '本文正在提取结构化阅读，请等待完成或取消当前任务'); const lease = this.register(clientRequestId); this.paperRequests.set(paperId, clientRequestId); lease.paperId = paperId; return lease;
  }
  activeRequest(paperId: string): string | null {return this.paperRequests.get(paperId) ?? null;}
  async cancel(clientRequestId: string): Promise<boolean> {try {return await this.registry.cancel(clientRequestId);} catch {throw new AnalysisError('TemporaryUnavailable');}}
  remove(clientRequestId: string): void {try {this.registry.remove(clientRequestId);} catch { /* Original remove ignores registry failure. */ }}
}
export class PaperAnalysisWorkflowLease implements Disposable {
  private disposed = false;
  constructor(readonly clientRequestId: string, readonly manager: PaperAnalysisWorkflowManager, private readonly cancellation: CancellationSignal, public paperId: string | null) {}
  signal(): CancellationSignal {return this.cancellation;}
  [Symbol.dispose](): void {if (this.disposed) return; this.disposed = true; this.manager.remove(this.clientRequestId); if (this.paperId !== null && this.manager.paperRequests.get(this.paperId) === this.clientRequestId) this.manager.paperRequests.delete(this.paperId);}
}
function trim(value: string): string {return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');}
