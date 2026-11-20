import type {CommandContext} from './command-context.mts';
import {decodeAsset, type HostOperation} from './electron-protocol.mts';

/** Physical inputs of the original commands; business algorithms stay in Core.
 * The production build has dynamic writing activation, so the optional static
 * SyncTeX owner is absent and Query.select retains its original runtime path.
 */
export function electronCommandPorts(host: (operation: HostOperation) => Promise<unknown>): Pick<CommandContext,
  'attachments' | 'dictionary' | 'download' | 'noteExport' | 'compile'> {
  const assets = {async get(relative: string) {
    const asset = decodeAsset(await host({name: 'resolve-asset', path: '/' + relative, https: false}));
    return asset === null ? null : {bytes: asset.bytes};
  }};
  return {
    attachments: {async revealItemsInDirectory(paths) {await host({name: 'reveal-items', paths: [...paths]});}},
    dictionary: assets,
    download: {async downloadDirectory() {
      const value = await host({name: 'downloads-directory'});
      if (typeof value !== 'string') throw new Error('CORE_DOWNLOAD_DIRECTORY_INVALID');
      return value;
    }},
    noteExport: {assetResolver: () => assets},
    compile: {agentCompileSynctex: () => null},
  };
}
