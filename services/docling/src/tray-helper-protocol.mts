export interface TrayRemoteStatus {
  serviceInstanceId: string;
  state: string;
  port: number;
  activeClientCount: number | null;
  activeRequestCount: number | null;
}

export function trayStatusLabel(status: Pick<TrayRemoteStatus, 'state' | 'activeRequestCount'>): string {
  if (status.state === 'draining') return '状态：正在退出，等待当前处理结束';
  if (status.state !== 'ready') return '状态：正在启动／加载模型';
  if ((status.activeRequestCount ?? 0) > 0) return `状态：正在解析（${status.activeRequestCount} 个任务）`;
  return '状态：运行中，等待解析';
}
