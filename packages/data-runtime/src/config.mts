import {DataRuntimeError} from './contracts.mts';
/** Original desktop thresholds. Triggers never grant retention or device durability. */
export class LogConfig {
  constructor(readonly path: string, readonly targetFileBytes = 4n * 1024n * 1024n,
    readonly purgeThresholdBytes = 4n * 1024n * 1024n, readonly rewriteThresholdBytes = 4n * 1024n * 1024n,
    readonly maxManagedFileBytes = 256n * 1024n * 1024n, readonly maintenanceReserveBytes = 16n * 1024n * 1024n) {}
  static desktop(path: string): LogConfig {return new LogConfig(path);}
  validate(): void {
    if (!this.path.isWellFormed()) throw new DataRuntimeError('log_invalid_argument', {phase: 'log path is not UTF-8'});
    if (this.targetFileBytes === 0n || this.purgeThresholdBytes < this.targetFileBytes
      || this.rewriteThresholdBytes < this.targetFileBytes || this.maintenanceReserveBytes < this.targetFileBytes * 2n
      || this.maxManagedFileBytes <= this.maintenanceReserveBytes + 128n * 1024n
      || this.maxManagedFileBytes > 0x7fff_ffff_ffff_ffffn) {
      throw new DataRuntimeError('log_invalid_argument', {phase: 'invalid file or purge threshold'});
    }
  }
}
