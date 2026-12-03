/** Physical mature ZIP fixture writer must permit original untrusted names; no custom parser or fake result. */
export interface ZipEntryWriter {writeAll(bytes: Uint8Array): Promise<void>;}
export interface UnsafeZipFixtureWriter extends AsyncDisposable {startFile(path: string): Promise<ZipEntryWriter>; finish(): Promise<void>;}
export type OpenUnsafeZipFixture = (filename: string) => Promise<UnsafeZipFixtureWriter>;
