import {platform} from './save-original-platform-node.mts';
import type {NalLifecyclePlatform} from './service-nal-lifecycle-original-fixture.mts';

export interface DoiTasks extends NalLifecyclePlatform {
  readonly fifo: typeof platform.fifo;
  readonly isFinished: typeof platform.isFinished;
}
export const tasks: DoiTasks = platform;
