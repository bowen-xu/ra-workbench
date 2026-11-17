import {readFile} from 'node:fs/promises';
import koffi from 'koffi';

export interface ProcessIo {readonly readBytes: bigint; readonly writeBytes: bigint;}

/** The SDK's rusage_info_v2 is 160 bytes, with disk counters at 144 and 152. */
export async function processIo(): Promise<ProcessIo> {
  if (process.platform === 'darwin') {
    const buffer = Buffer.alloc(160);
    const library = koffi.load('/usr/lib/libproc.dylib');
    try {
      const query = library.func('int proc_pid_rusage(int pid, int flavor, void *buffer)');
      const status: unknown = query(process.pid, 2, buffer);
      if (status !== 0) throw new Error('PROCESS_IO_RUSAGE_FAILED');
      return {readBytes: buffer.readBigUInt64LE(144), writeBytes: buffer.readBigUInt64LE(152)};
    } finally {
      library.unload();
    }
  }
  if (process.platform === 'linux') {
    const body = await readFile('/proc/self/io', 'utf8');
    const read = /^read_bytes:\s*(\d+)$/m.exec(body)?.[1];
    const written = /^write_bytes:\s*(\d+)$/m.exec(body)?.[1];
    if (!read || !written) throw new Error('PROCESS_IO_PROC_INVALID');
    return {readBytes: BigInt(read), writeBytes: BigInt(written)};
  }
  throw new Error('PROCESS_IO_PLATFORM_UNVERIFIED');
}
