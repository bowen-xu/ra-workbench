// Original src/bin/note-pdf-worker.rs, Workbench c54f796.
// A disposable process owns the native renderer; host publication/cancellation stays in the original host owner.
try {
  if (process.platform !== 'darwin') {
    throw new Error('NOTE_PDF_PLATFORM_UNAVAILABLE：此平台尚无原生 PDF 导出。');
  }
  const {run} = await import('../../../../services/core/src/note-export/native-pdf.mts');
  await run(process.argv.slice(2));
  // The Rust entry returns after its autorelease pool drains. Electron also needs its process lifetime ended.
  const {app} = await import('electron');
  app.exit(0);
} catch (cause) {
  process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exit(1);
}
