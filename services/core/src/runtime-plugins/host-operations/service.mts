import type {CommandContext} from '../../app/command-context.mts';
import type {CommandReply} from '../../app/command-protocol.mts';

/**
 * Generic native-operation owner.
 *
 * The plugin transport selects a package capability and operation. The
 * application installs the compatibility executor during bootstrap so the
 * transport boundary does not call the Core command dispatcher directly.
 * Replacing that executor with a package-owned host is consequently a
 * lifecycle change, rather than another renderer command-table change.
 */
export type PluginNativeOperationExecutor = (context: CommandContext, requestId: string, operation: string,
  packageKey: string, payload: Uint8Array) => Promise<CommandReply>;

export class PluginNativeOperationService {
  private executor: PluginNativeOperationExecutor | undefined;

  setExecutor(executor: PluginNativeOperationExecutor): void {
    if (this.executor !== undefined) throw new Error('plugin_native_operation_executor_already_set');
    this.executor = executor;
  }

  async execute(context: CommandContext, requestId: string, operation: string, packageKey: string,
    payload: Uint8Array): Promise<CommandReply> {
    const executor = this.executor;
    if (executor === undefined) throw new Error('plugin_native_operation_executor_unavailable');
    return executor(context, requestId, operation, packageKey, payload);
  }
}
