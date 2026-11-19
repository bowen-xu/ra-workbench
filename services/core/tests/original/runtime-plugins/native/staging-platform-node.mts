// The original Unix FIFO fixture uses the same real mkfifo syscall as workspace tests.
export {fifo as mkfifo} from '../../agent/workspace/lease-fixture.mts';
