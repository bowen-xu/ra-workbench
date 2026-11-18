// Build-selected replacement for Rust cfg; environment variables cannot enable development-only imports.
export const DEBUG_ASSERTIONS=false as const;
export const DEVELOPMENT_DATA=false as const;
