// Default build-selected entry has no reference to development-only modules or chunks.
export async function loadDevelopmentEntries():Promise<never>{throw new Error('development-data entry is absent from the production build');}
