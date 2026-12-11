//! Owned local Raft Engine log library exposed to Node.js/Electron via C-ABI.
pub mod config;
pub mod envelope;
pub mod error;
pub mod extent;
pub mod ffi;
pub mod io_counters;
pub mod log;

pub use config::LogConfig;
pub use error::{LogError, LogResult};
pub use extent::ExtentUsage;
pub use io_counters::{LogIoCounters, LogIoSnapshot};
pub use log::{ImportAnchor, LogHead, LogRecord, Maintenance, MaterializedPrefixProof, RaftLog};
