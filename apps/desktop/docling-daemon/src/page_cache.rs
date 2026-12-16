//! Resumable on-disk per-page cache for Docling PDF conversions.
//!
//! Pages are cached under `<root>/<doc_key>/page-<06d>.json` where `doc_key`
//! binds the raw PDF SHA-256 and the Docling `execution_identity` (engine +
//! FP32 models + parser revision). Each page write is atomic (temp file +
//! persist) so crashes, cancellations, or single-page timeouts never corrupt
//! earlier completed pages.

use docling_pdf::{PageCache, PageOut};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const FORMAT_VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedPageRecord {
    format_version: u32,
    page_index: usize,
    data: PageOut,
}

#[derive(Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClearReport {
    pub deleted_bytes: u64,
    pub deleted_file_count: u64,
    pub skipped_active_count: u64,
}

pub(crate) fn doc_key(pdf_bytes: &[u8], execution_identity: &str) -> String {
    let pdf_hash = format!("{:x}", Sha256::digest(pdf_bytes));
    let mut digest = Sha256::new();
    digest.update(b"v1\0");
    digest.update(pdf_hash.as_bytes());
    digest.update(b"\0");
    digest.update(execution_identity.as_bytes());
    format!("{:x}", digest.finalize())
}

fn is_valid_doc_key(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn ensure_private_dir(path: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err("页面缓存目录包含符号链接，已拒绝访问".into());
        }
        if !meta.is_dir() {
            return Err("页面缓存路径不是目录".into());
        }
        return Ok(());
    }
    fs::create_dir_all(path).map_err(|e| format!("无法创建页面缓存目录：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn measure_tree_no_symlinks(path: &Path) -> Result<(u64, u64), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("无法读取缓存元数据：{e}"))?;
    if meta.file_type().is_symlink() {
        return Err("页面缓存目录包含符号链接，无法安全清理".into());
    }
    if meta.is_file() {
        return Ok((meta.len(), 1));
    }
    if !meta.is_dir() {
        return Ok((0, 0));
    }
    let mut total_bytes = 0u64;
    let mut total_files = 0u64;
    for entry in fs::read_dir(path).map_err(|e| format!("无法读取缓存目录：{e}"))? {
        let entry = entry.map_err(|e| format!("无法遍历缓存目录：{e}"))?;
        let (bytes, files) = measure_tree_no_symlinks(&entry.path())?;
        total_bytes = total_bytes.saturating_add(bytes);
        total_files = total_files.saturating_add(files);
    }
    Ok((total_bytes, total_files))
}

pub(crate) struct PageCacheStore {
    root: PathBuf,
    active_docs: Mutex<HashMap<String, usize>>,
}

pub(crate) struct ActiveDocGuard {
    store: Arc<PageCacheStore>,
    doc_key: String,
}

impl Drop for ActiveDocGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.store.active_docs.lock() {
            if let Some(count) = active.get_mut(&self.doc_key) {
                if *count <= 1 {
                    active.remove(&self.doc_key);
                } else {
                    *count -= 1;
                }
            }
        }
    }
}

pub(crate) struct DocumentPageCache {
    dir: PathBuf,
}

impl DocumentPageCache {
    fn page_path(&self, page_index: usize) -> PathBuf {
        self.dir.join(format!("page-{page_index:06}.json"))
    }

    pub(crate) fn cached_page_count(&self) -> usize {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return 0;
        };
        entries
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.starts_with("page-") && name.ends_with(".json"))
            })
            .count()
    }
}

impl PageCache for DocumentPageCache {
    fn load(&self, page_index: usize) -> Option<PageOut> {
        let path = self.page_path(page_index);
        let meta = fs::symlink_metadata(&path).ok()?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return None;
        }
        let bytes = fs::read(&path).ok()?;
        match serde_json::from_slice::<CachedPageRecord>(&bytes) {
            Ok(record)
                if record.format_version == FORMAT_VERSION && record.page_index == page_index =>
            {
                Some(record.data)
            }
            _ => {
                // Corrupt or obsolete page cache entry: drop it so it is cleanly recomputed.
                let _ = fs::remove_file(&path);
                None
            }
        }
    }

    fn save(&self, page_index: usize, out: &PageOut) -> Result<(), String> {
        ensure_private_dir(&self.dir)?;
        let target = self.page_path(page_index);
        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                return Err("页面缓存目标文件是符号链接".into());
            }
        }
        let record = CachedPageRecord {
            format_version: FORMAT_VERSION,
            page_index,
            data: out.clone(),
        };
        let bytes =
            serde_json::to_vec(&record).map_err(|e| format!("序列化页面缓存失败：{e}"))?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.dir)
            .map_err(|e| format!("创建临时缓存文件失败：{e}"))?;
        temp.write_all(&bytes)
            .map_err(|e| format!("写入页面缓存失败：{e}"))?;
        temp.persist(&target)
            .map_err(|e| format!("提交页面缓存文件失败：{}", e.error))?;
        Ok(())
    }
}

impl PageCacheStore {
    pub(crate) fn new(root: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            root,
            active_docs: Mutex::new(HashMap::new()),
        })
    }

    pub(crate) fn open_doc(
        self: &Arc<Self>,
        doc_key: String,
    ) -> Result<(Arc<DocumentPageCache>, ActiveDocGuard), String> {
        if !is_valid_doc_key(&doc_key) {
            return Err("无效的页面缓存键".into());
        }
        ensure_private_dir(&self.root)?;
        let dir = self.root.join(&doc_key);
        if let Ok(mut active) = self.active_docs.lock() {
            *active.entry(doc_key.clone()).or_insert(0) += 1;
        } else {
            return Err("页面缓存锁不可用".into());
        }
        let guard = ActiveDocGuard {
            store: Arc::clone(self),
            doc_key,
        };
        Ok((Arc::new(DocumentPageCache { dir }), guard))
    }

    pub(crate) fn clear_inactive(&self) -> Result<ClearReport, String> {
        let meta = match fs::symlink_metadata(&self.root) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ClearReport::default()),
            Err(e) => return Err(format!("无法访问页面缓存目录：{e}")),
        };
        if meta.file_type().is_symlink() {
            return Err("页面缓存根目录是符号链接，已拒绝清理".into());
        }
        if !meta.is_dir() {
            return Err("页面缓存路径不是目录".into());
        }
        let active_snapshot: HashMap<String, usize> = self
            .active_docs
            .lock()
            .map_err(|_| "页面缓存锁不可用".to_string())?
            .clone();
        let mut report = ClearReport::default();
        let mut targets: Vec<(PathBuf, bool, u64, u64)> = Vec::new();
        for entry in fs::read_dir(&self.root).map_err(|e| format!("无法读取页面缓存目录：{e}"))? {
            let entry = entry.map_err(|e| format!("无法遍历页面缓存目录：{e}"))?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let entry_meta = fs::symlink_metadata(&path)
                .map_err(|e| format!("无法读取缓存项元数据：{e}"))?;
            if entry_meta.file_type().is_symlink() {
                return Err("页面缓存目录包含符号链接，无法安全清理".into());
            }
            if entry_meta.is_dir() && active_snapshot.get(&name).copied().unwrap_or(0) > 0 {
                report.skipped_active_count = report.skipped_active_count.saturating_add(1);
                continue;
            }
            let (bytes, files) = measure_tree_no_symlinks(&path)?;
            targets.push((path, entry_meta.is_dir(), bytes, files));
        }
        for (path, is_dir, bytes, files) in targets {
            let removal = if is_dir {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
            match removal {
                Ok(()) => {
                    report.deleted_bytes = report.deleted_bytes.saturating_add(bytes);
                    report.deleted_file_count = report.deleted_file_count.saturating_add(files);
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("清理页面缓存失败：{e}")),
            }
        }
        Ok(report)
    }
}
