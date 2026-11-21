export interface HeifHandle {readonly width: number; readonly height: number;}
export interface HeifImage {readonly width: number; readonly height: number; readonly stride: number; readonly interleaved: {readonly data: Uint8Array; readonly stride: number} | null; close(): Promise<void>;}
export interface HeifContext {primaryImageHandle(): Promise<HeifHandle>; decode(handle: HeifHandle, options: {colourSpace: 'rgb'; chroma: 'rgb'}): Promise<HeifImage>; close(): Promise<void>;}
export async function openHeif(_bytes: Uint8Array): Promise<HeifContext> {
  throw new Error('HEIF input requires a reviewed native decoder; the TypeScript build does not enable HEIF');
}
