import type {AppStore} from './app-store.mts';
export async function attach(original: AppStore): Promise<AppStore> {return original;}
