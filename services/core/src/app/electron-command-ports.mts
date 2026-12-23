import type {CommandContext} from './command-context.mts';
import {decodeAsset, type HostOperation} from './electron-protocol.mts';

/** Physical inputs of the original commands; business algorithms stay in Core. */
export function electronCommandPorts(host: (operation: HostOperation) => Promise<unknown>): Pick<CommandContext,
  'dictionary' | 'download' | 'noteExport' | 'fontAssets'> {
  const assets = {async get(relative: string) {
    const asset = decodeAsset(await host({name: 'resolve-asset', path: '/' + relative, https: false}));
    return asset === null ? null : {bytes: asset.bytes};
  }};
  return {
    dictionary: assets,
    download: {async downloadDirectory() {
      const value = await host({name: 'downloads-directory'});
      if (typeof value !== 'string') throw new Error('CORE_DOWNLOAD_DIRECTORY_INVALID');
      return value;
    }},
    noteExport: {assetResolver: () => assets},
    fontAssets: assets,
  };
}
