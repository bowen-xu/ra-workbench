//! Safe C-ABI bridge exposing `RaftLog` to Node.js / Electron via `koffi`.
//! Every entry point catches Rust panics and reports structured JSON errors.
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    ptr,
    slice,
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{LogConfig, LogError, LogIoCounters, MaterializedPrefixProof, RaftLog};

pub struct RaftLogHandle {
    log: Mutex<Option<RaftLog>>,
    io: LogIoCounters,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FfiError {
    kind: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    used: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reserved: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<String>,
}

impl From<&LogError> for FfiError {
    fn from(error: &LogError) -> Self {
        match error {
            LogError::CapacityNotAccepted {
                used,
                reserved,
                requested,
                limit,
            } => Self {
                kind: "CapacityNotAccepted",
                message: error.to_string(),
                operation: None,
                used: Some(used.to_string()),
                reserved: Some(reserved.to_string()),
                requested: Some(requested.to_string()),
                limit: Some(limit.to_string()),
            },
            LogError::InvalidArgument(_) => Self {
                kind: "InvalidArgument",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::EpochMismatch => Self {
                kind: "EpochMismatch",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Corrupt(_) => Self {
                kind: "Corrupt",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Compacted => Self {
                kind: "Compacted",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Poisoned => Self {
                kind: "Poisoned",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::EnginePanic { operation } => Self {
                kind: "EnginePanic",
                message: error.to_string(),
                operation: Some(operation),
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Engine { operation, .. } => Self {
                kind: "Engine",
                message: error.to_string(),
                operation: Some(operation),
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Io { operation, .. } => Self {
                kind: "Io",
                message: error.to_string(),
                operation: Some(operation),
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::RecordTooLarge => Self {
                kind: "RecordTooLarge",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::Encoding { operation, .. } => Self {
                kind: "Encoding",
                message: error.to_string(),
                operation: Some(operation),
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::MissingLog => Self {
                kind: "MissingLog",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::InvalidPairing => Self {
                kind: "InvalidPairing",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::InvalidPrefixProof => Self {
                kind: "InvalidPrefixProof",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
            LogError::ImportIdentityConflict => Self {
                kind: "ImportIdentityConflict",
                message: error.to_string(),
                operation: None,
                used: None,
                reserved: None,
                requested: None,
                limit: None,
            },
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenRequest {
    path: String,
    expected_epoch: Option<String>,
    mode: String,
    target_file_bytes: Option<u64>,
    purge_threshold_bytes: Option<u64>,
    rewrite_threshold_bytes: Option<u64>,
    max_managed_file_bytes: Option<u64>,
    maintenance_reserve_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestorePrefixRequest {
    path: String,
    epoch: String,
    position: String,
    sql_durable_position: String,
    retention_safe_position: String,
    migration_id: String,
    snapshot_sha256: String,
    target_file_bytes: Option<u64>,
    purge_threshold_bytes: Option<u64>,
    rewrite_threshold_bytes: Option<u64>,
    max_managed_file_bytes: Option<u64>,
    maintenance_reserve_bytes: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeadResponse {
    epoch: String,
    position: String,
    synced: String,
    compacted: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceHintResponse {
    due: bool,
    extent: String,
    step_bytes: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceResponse {
    compaction_suggested: bool,
    bytes_on_disk: String,
    logical_bytes: String,
    files: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtentUsageResponse {
    managed_file_extent_bytes: String,
    reserved_bytes: String,
    hard_limit_bytes: String,
    maintenance_reserve_bytes: String,
    managed_files: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IoSnapshotResponse {
    write_calls: String,
    write_bytes: String,
    write_errors: String,
    sync_calls: String,
    sync_errors: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportAnchorResponse {
    migration_id: String,
    snapshot_sha256: String,
    position: String,
}

unsafe fn write_bytes(bytes: Vec<u8>, out_ptr: *mut *mut u8, out_len: *mut usize) {
    if out_ptr.is_null() || out_len.is_null() {
        return;
    }
    let mut boxed = bytes.into_boxed_slice();
    let len = boxed.len();
    let raw = if len == 0 {
        ptr::null_mut()
    } else {
        let p = boxed.as_mut_ptr();
        std::mem::forget(boxed);
        p
    };
    unsafe {
        *out_ptr = raw;
        *out_len = len;
    }
}

unsafe fn write_error(error: FfiError, out_err_ptr: *mut *mut u8, out_err_len: *mut usize) -> i32 {
    let encoded = serde_json::to_vec(&error)
        .unwrap_or_else(|_| b"{\"kind\":\"Internal\",\"message\":\"error encode failed\"}".to_vec());
    unsafe { write_bytes(encoded, out_err_ptr, out_err_len) };
    1
}

unsafe fn write_log_error(
    error: &LogError,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe { write_error(FfiError::from(error), out_err_ptr, out_err_len) }
}

unsafe fn read_slice<'a>(ptr: *const u8, len: usize) -> Result<&'a [u8], FfiError> {
    if len == 0 {
        return Ok(&[]);
    }
    if ptr.is_null() {
        return Err(FfiError {
            kind: "InvalidArgument",
            message: "null buffer pointer".to_owned(),
            operation: None,
            used: None,
            reserved: None,
            requested: None,
            limit: None,
        });
    }
    Ok(unsafe { slice::from_raw_parts(ptr, len) })
}

fn build_config(
    path: String,
    target_file_bytes: Option<u64>,
    purge_threshold_bytes: Option<u64>,
    rewrite_threshold_bytes: Option<u64>,
    max_managed_file_bytes: Option<u64>,
    maintenance_reserve_bytes: Option<u64>,
) -> LogConfig {
    let mut config = LogConfig::desktop(PathBuf::from(path));
    if let Some(v) = target_file_bytes {
        config.target_file_bytes = v;
    }
    if let Some(v) = purge_threshold_bytes {
        config.purge_threshold_bytes = v;
    }
    if let Some(v) = rewrite_threshold_bytes {
        config.rewrite_threshold_bytes = v;
    }
    if let Some(v) = max_managed_file_bytes {
        config.max_managed_file_bytes = v;
    }
    if let Some(v) = maintenance_reserve_bytes {
        config.maintenance_reserve_bytes = v;
    }
    config
}

unsafe fn guarded(
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
    action: impl FnOnce() -> Result<(), LogError>,
) -> i32 {
    if !out_err_ptr.is_null() {
        unsafe { *out_err_ptr = ptr::null_mut() };
    }
    if !out_err_len.is_null() {
        unsafe { *out_err_len = 0 };
    }
    match catch_unwind(AssertUnwindSafe(action)) {
        Ok(Ok(())) => 0,
        Ok(Err(error)) => unsafe { write_log_error(&error, out_err_ptr, out_err_len) },
        Err(_) => unsafe {
            write_error(
                FfiError {
                    kind: "EnginePanic",
                    message: "unexpected Rust panic across FFI boundary".to_owned(),
                    operation: Some("ffi"),
                    used: None,
                    reserved: None,
                    requested: None,
                    limit: None,
                },
                out_err_ptr,
                out_err_len,
            )
        },
    }
}

fn with_handle<T>(
    handle: *mut RaftLogHandle,
    action: impl FnOnce(&mut RaftLog) -> Result<T, LogError>,
) -> Result<T, LogError> {
    if handle.is_null() {
        return Err(LogError::Poisoned);
    }
    let handle = unsafe { &*handle };
    let mut guard = handle.log.lock().map_err(|_| LogError::Poisoned)?;
    let log = guard.as_mut().ok_or(LogError::Poisoned)?;
    action(log)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let slice_ptr = ptr::slice_from_raw_parts_mut(ptr, len);
        drop(Box::from_raw(slice_ptr));
    }));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_open(
    req_ptr: *const u8,
    req_len: usize,
    out_handle: *mut *mut RaftLogHandle,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            if out_handle.is_null() {
                return Err(LogError::InvalidArgument("null out_handle"));
            }
            *out_handle = ptr::null_mut();
            let raw = read_slice(req_ptr, req_len)
                .map_err(|_| LogError::InvalidArgument("invalid open request buffer"))?;
            let req: OpenRequest = serde_json::from_slice(raw)
                .map_err(|_| LogError::InvalidArgument("invalid open request json"))?;
            let expected_epoch = match req.expected_epoch {
                Some(ref s) => {
                    let parsed = Uuid::parse_str(s).map_err(|_| LogError::EpochMismatch)?;
                    if parsed.is_nil() {
                        return Err(LogError::EpochMismatch);
                    }
                    Some(parsed)
                }
                None => None,
            };
            let config = build_config(
                req.path,
                req.target_file_bytes,
                req.purge_threshold_bytes,
                req.rewrite_threshold_bytes,
                req.max_managed_file_bytes,
                req.maintenance_reserve_bytes,
            );
            let io = LogIoCounters::default();
            let log = match req.mode.as_str() {
                "open" => RaftLog::open_config_with_io(config, expected_epoch, io.clone())?,
                "existing" => {
                    RaftLog::open_existing_config_with_io(config, expected_epoch, io.clone())?
                }
                "fresh" => RaftLog::open_fresh_config_with_io(config, expected_epoch, io.clone())?,
                "preparing" => {
                    let epoch = expected_epoch.ok_or(LogError::EpochMismatch)?;
                    RaftLog::open_preparing_config_with_io(config, epoch, io.clone())?
                }
                _ => return Err(LogError::InvalidArgument("unknown open mode")),
            };
            let boxed = Box::new(RaftLogHandle {
                log: Mutex::new(Some(log)),
                io,
            });
            *out_handle = Box::into_raw(boxed);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_restore_prefix(
    req_ptr: *const u8,
    req_len: usize,
    out_handle: *mut *mut RaftLogHandle,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            if out_handle.is_null() {
                return Err(LogError::InvalidArgument("null out_handle"));
            }
            *out_handle = ptr::null_mut();
            let raw = read_slice(req_ptr, req_len)
                .map_err(|_| LogError::InvalidArgument("invalid restore request buffer"))?;
            let req: RestorePrefixRequest = serde_json::from_slice(raw)
                .map_err(|_| LogError::InvalidPrefixProof)?;
            let epoch = Uuid::parse_str(&req.epoch).map_err(|_| LogError::InvalidPrefixProof)?;
            let position = req
                .position
                .parse::<u64>()
                .map_err(|_| LogError::InvalidPrefixProof)?;
            let sql_durable_position = req
                .sql_durable_position
                .parse::<u64>()
                .map_err(|_| LogError::InvalidPrefixProof)?;
            let retention_safe_position = req
                .retention_safe_position
                .parse::<u64>()
                .map_err(|_| LogError::InvalidPrefixProof)?;
            let config = build_config(
                req.path,
                req.target_file_bytes,
                req.purge_threshold_bytes,
                req.rewrite_threshold_bytes,
                req.max_managed_file_bytes,
                req.maintenance_reserve_bytes,
            );
            let io = LogIoCounters::default();
            let log = RaftLog::restore_materialized_prefix(
                config,
                MaterializedPrefixProof {
                    epoch,
                    position,
                    sql_durable_position,
                    retention_safe_position,
                    migration_id: req.migration_id,
                    snapshot_sha256: req.snapshot_sha256,
                },
                io.clone(),
            )?;
            let boxed = Box::new(RaftLogHandle {
                log: Mutex::new(Some(log)),
                io,
            });
            *out_handle = Box::into_raw(boxed);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_head(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let head = with_handle(handle, |log| log.head())?;
            let payload = serde_json::to_vec(&HeadResponse {
                epoch: head.epoch.to_string(),
                position: head.accepted_position.to_string(),
                synced: head.synced_position.to_string(),
                compacted: head.compacted_position.to_string(),
            })
            .map_err(|_| LogError::Corrupt("failed to serialize head"))?;
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_import_anchor(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let anchor = with_handle(handle, |log| log.import_anchor())?;
            let payload = match anchor {
                Some(a) => serde_json::to_vec(&ImportAnchorResponse {
                    migration_id: a.migration_id,
                    snapshot_sha256: a.snapshot_sha256,
                    position: a.position.to_string(),
                })
                .map_err(|_| LogError::Corrupt("failed to serialize import anchor"))?,
                None => b"null".to_vec(),
            };
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_append(
    handle: *mut RaftLogHandle,
    position: u64,
    payload_ptr: *const u8,
    payload_len: usize,
    sync: u8,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let payload = read_slice(payload_ptr, payload_len)
                .map_err(|_| LogError::InvalidArgument("invalid payload buffer"))?;
            with_handle(handle, |log| log.append(position, payload, sync != 0))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_read_range(
    handle: *mut RaftLogHandle,
    start: u64,
    max_records: usize,
    max_bytes: usize,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let records = with_handle(handle, |log| log.read_range(start, max_records, max_bytes))?;
            let total: usize = 4
                + records
                    .iter()
                    .map(|r| 8 + 4 + r.payload.len())
                    .sum::<usize>();
            let mut framed = Vec::with_capacity(total);
            let count = u32::try_from(records.len())
                .map_err(|_| LogError::InvalidArgument("too many records"))?;
            framed.extend_from_slice(&count.to_le_bytes());
            for record in records {
                let len = u32::try_from(record.payload.len())
                    .map_err(|_| LogError::RecordTooLarge)?;
                framed.extend_from_slice(&record.position.to_le_bytes());
                framed.extend_from_slice(&len.to_le_bytes());
                framed.extend_from_slice(&record.payload);
            }
            write_bytes(framed, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_sync(
    handle: *mut RaftLogHandle,
    out_position: *mut u64,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            if out_position.is_null() {
                return Err(LogError::InvalidArgument("null out_position"));
            }
            let pos = with_handle(handle, |log| log.sync())?;
            *out_position = pos;
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_compact(
    handle: *mut RaftLogHandle,
    through: u64,
    sync: u8,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            with_handle(handle, |log| log.compact_prefix(through, sync != 0))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_maintenance_hint(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let (due, extent, step) = with_handle(handle, |log| {
                let (due, extent) = log.maintenance_hint()?;
                Ok((due, extent, log.maintenance_step_bytes()))
            })?;
            let payload = serde_json::to_vec(&MaintenanceHintResponse {
                due,
                extent: extent.to_string(),
                step_bytes: step.to_string(),
            })
            .map_err(|_| LogError::Corrupt("failed to serialize maintenance hint"))?;
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_purge(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let maint = with_handle(handle, |log| log.purge())?;
            let payload = serde_json::to_vec(&MaintenanceResponse {
                compaction_suggested: maint.compaction_suggested,
                bytes_on_disk: maint.bytes_on_disk.to_string(),
                logical_bytes: maint.logical_bytes.to_string(),
                files: maint.files,
            })
            .map_err(|_| LogError::Corrupt("failed to serialize maintenance"))?;
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_extent_usage(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let usage = with_handle(handle, |log| log.extent_usage())?;
            let payload = serde_json::to_vec(&ExtentUsageResponse {
                managed_file_extent_bytes: usage.managed_file_extent_bytes.to_string(),
                reserved_bytes: usage.reserved_bytes.to_string(),
                hard_limit_bytes: usage.hard_limit_bytes.to_string(),
                maintenance_reserve_bytes: usage.maintenance_reserve_bytes.to_string(),
                managed_files: usage.managed_files,
            })
            .map_err(|_| LogError::Corrupt("failed to serialize extent usage"))?;
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_io_snapshot(
    handle: *mut RaftLogHandle,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            if handle.is_null() {
                return Err(LogError::Poisoned);
            }
            let snap = (&*handle).io.snapshot();
            let payload = serde_json::to_vec(&IoSnapshotResponse {
                write_calls: snap.write_calls.to_string(),
                write_bytes: snap.write_bytes.to_string(),
                write_errors: snap.write_errors.to_string(),
                sync_calls: snap.sync_calls.to_string(),
                sync_errors: snap.sync_errors.to_string(),
            })
            .map_err(|_| LogError::Corrupt("failed to serialize io snapshot"))?;
            write_bytes(payload, out_ptr, out_len);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_backup(
    handle: *mut RaftLogHandle,
    dest_ptr: *const u8,
    dest_len: usize,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            let raw = read_slice(dest_ptr, dest_len)
                .map_err(|_| LogError::InvalidArgument("invalid backup path buffer"))?;
            let dest = std::str::from_utf8(raw)
                .map_err(|_| LogError::InvalidArgument("backup path is not UTF-8"))?;
            with_handle(handle, |log| log.backup_directory(std::path::Path::new(dest)))
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_close(
    handle: *mut RaftLogHandle,
    out_err_ptr: *mut *mut u8,
    out_err_len: *mut usize,
) -> i32 {
    unsafe {
        guarded(out_err_ptr, out_err_len, || {
            if handle.is_null() {
                return Ok(());
            }
            let h = &*handle;
            let taken = {
                let mut guard = h.log.lock().map_err(|_| LogError::Poisoned)?;
                guard.take()
            };
            // Dropping RaftLog releases raft-engine's exclusive directory lock.
            drop(taken);
            Ok(())
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ra_raft_log_drop(handle: *mut RaftLogHandle) {
    if handle.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        drop(Box::from_raw(handle));
    }));
}
