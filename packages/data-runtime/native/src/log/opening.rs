//! Engine opening and explicit empty-bootstrap metadata initialization.
use super::*;

#[derive(Clone, Copy)]
enum MetadataInitialization {
    FreshDirectory,
    PreparingEmpty,
}

impl RaftLog {
    pub fn open(path: impl AsRef<Path>, expected_epoch: Option<Uuid>) -> LogResult<Self> {
        Self::open_config(LogConfig::desktop(path), expected_epoch)
    }

    pub fn open_config(config: LogConfig, expected_epoch: Option<Uuid>) -> LogResult<Self> {
        Self::open_with_file_system(config, expected_epoch, Arc::new(DefaultFileSystem))
    }

    /// Bind a fresh per-opening observer before any engine initialization or
    /// recovery I/O. Keep a clone to sample failures and the final close window.
    pub fn open_config_with_io(
        config: LogConfig,
        expected_epoch: Option<Uuid>,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        Self::open_with_initialization(
            config,
            expected_epoch,
            Arc::new(DefaultFileSystem),
            MetadataInitialization::FreshDirectory,
            io,
        )
    }

    /// Only a trusted SQL schema-1 `preparing` pair at position zero may select
    /// this bootstrap recovery. Missing metadata is initialized only after the
    /// published engine proves it has no entries or KV data. Ready pairs must
    /// use ordinary open; this never replaces accepted business records.
    pub fn open_preparing(path: impl AsRef<Path>, expected_epoch: Uuid) -> LogResult<Self> {
        Self::open_preparing_with_io(path, expected_epoch, LogIoCounters::default())
    }

    /// The same trusted empty-bootstrap recovery as `open_preparing`, with an
    /// observer installed before the engine opens. No pairing rules change.
    pub fn open_preparing_with_io(
        path: impl AsRef<Path>,
        expected_epoch: Uuid,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        Self::open_preparing_config_with_io(LogConfig::desktop(path), expected_epoch, io)
    }

    pub fn open_preparing_config_with_io(
        config: LogConfig,
        expected_epoch: Uuid,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        let log = Self::open_with_initialization(
            config,
            Some(expected_epoch),
            Arc::new(DefaultFileSystem),
            MetadataInitialization::PreparingEmpty,
            io,
        )?;
        if log.head.accepted_position != 0 || log.head.compacted_position != 0 {
            return Err(LogError::Corrupt(
                "preparing log contains accepted business records",
            ));
        }
        Ok(log)
    }

    pub fn open_existing_config_with_io(
        config: LogConfig,
        expected_epoch: Option<Uuid>,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        let has_files = match fs::read_dir(&config.path) {
            Ok(mut entries) => entries
                .next()
                .transpose()
                .map_err(|source| LogError::Io {
                    operation: "inspect log directory",
                    source,
                })?
                .is_some(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(source) => {
                return Err(LogError::Io {
                    operation: "inspect log directory",
                    source,
                });
            }
        };
        if !has_files {
            return Err(LogError::MissingLog);
        }
        Self::open_config_with_io(config, expected_epoch, io)
    }

    pub fn open_fresh_config_with_io(
        config: LogConfig,
        expected_epoch: Option<Uuid>,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        let has_files = match fs::read_dir(&config.path) {
            Ok(mut entries) => entries
                .next()
                .transpose()
                .map_err(|source| LogError::Io {
                    operation: "inspect log directory",
                    source,
                })?
                .is_some(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(source) => {
                return Err(LogError::Io {
                    operation: "inspect log directory",
                    source,
                });
            }
        };
        if has_files {
            return Err(LogError::InvalidPairing);
        }
        Self::open_config_with_io(config, expected_epoch, io)
    }

    pub fn restore_materialized_prefix(
        config: LogConfig,
        proof: MaterializedPrefixProof,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        if proof.epoch.is_nil()
            || Uuid::parse_str(&proof.migration_id)
                .map(|id| id.is_nil())
                .unwrap_or(true)
            || proof.snapshot_sha256.len() != 64
            || !proof
                .snapshot_sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            || proof.position == u64::MAX
            || proof.sql_durable_position < proof.position
            || proof.retention_safe_position < proof.position
        {
            return Err(LogError::InvalidPrefixProof);
        }
        let mut log = Self::open_config_with_io(config, Some(proof.epoch), io)?;
        if let Some(anchor) = log.import_anchor()? {
            if anchor.migration_id != proof.migration_id
                || anchor.snapshot_sha256 != proof.snapshot_sha256
                || anchor.position != proof.position
            {
                return Err(LogError::ImportIdentityConflict);
            }
            return Ok(log);
        }
        if log.head.accepted_position != 0 || log.head.compacted_position != 0 {
            return Err(LogError::InvalidPrefixProof);
        }
        let anchor = ImportAnchor {
            migration_id: proof.migration_id,
            snapshot_sha256: proof.snapshot_sha256,
            position: proof.position,
        };
        let anchor_bytes = serde_json::to_vec(&anchor).map_err(|_| LogError::InvalidPrefixProof)?;
        let next = LogHead {
            epoch: log.head.epoch,
            accepted_position: proof.position,
            synced_position: proof.position,
            compacted_position: proof.position,
        };
        let mut batch = LogBatch::default();
        put_state(&mut batch, next)?;
        batch
            .put(GROUP, IMPORT_ANCHOR_KEY.to_vec(), anchor_bytes)
            .map_err(|source| LogError::Encoding {
                operation: "encode import anchor",
                source,
            })?;
        log.call("restore materialized prefix", |engine| {
            engine.write(&mut batch, true)
        })?;
        log.head = next;
        Ok(log)
    }
}

impl<F: FileSystem> RaftLog<F> {
    pub(super) fn open_with_file_system(
        config: LogConfig,
        expected_epoch: Option<Uuid>,
        fs: Arc<F>,
    ) -> LogResult<Self> {
        Self::open_with_initialization(
            config,
            expected_epoch,
            fs,
            MetadataInitialization::FreshDirectory,
            LogIoCounters::default(),
        )
    }

    fn open_with_initialization(
        config: LogConfig,
        expected_epoch: Option<Uuid>,
        fs: Arc<F>,
        initialization: MetadataInitialization,
        io: LogIoCounters,
    ) -> LogResult<Self> {
        if expected_epoch.is_some_and(|epoch| epoch.is_nil()) {
            return Err(LogError::InvalidArgument("store epoch cannot be nil"));
        }
        let engine_config = config.engine_config()?;
        let existed_nonempty = match fs::read_dir(&config.path) {
            Ok(mut entries) => entries
                .next()
                .transpose()
                .map_err(|source| LogError::Io {
                    operation: "inspect log directory",
                    source,
                })?
                .is_some(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(source) => {
                return Err(LogError::Io {
                    operation: "inspect log directory",
                    source,
                });
            }
        };
        create_private_directory(&config.path)?;
        let account = Account::inventory(
            &config.path,
            config.max_managed_file_bytes,
            config.maintenance_reserve_bytes,
        )
        .map_err(|source| LogError::Io {
            operation: "inventory log extents",
            source,
        })?;
        let tracked_fs = Arc::new(ExtentFileSystem::new(fs, account.clone(), io.clone()));
        let engine = match catch_unwind(AssertUnwindSafe(|| {
            Engine::open_with_file_system(engine_config, tracked_fs)
        })) {
            Ok(Ok(engine)) => engine,
            Ok(Err(source)) => {
                return Err(LogError::Engine {
                    operation: "open",
                    source,
                });
            }
            Err(_) => return Err(LogError::EnginePanic { operation: "open" }),
        };
        let mut log = Self {
            engine,
            account,
            io,
            target_file_bytes: config.target_file_bytes,
            maintenance_trigger_bytes: config.target_file_bytes.saturating_mul(4),
            path: config.path,
            head: LogHead {
                epoch: Uuid::nil(),
                accepted_position: 0,
                synced_position: 0,
                compacted_position: 0,
            },
            poisoned: false,
        };
        let state = log.call("recover state", |engine| {
            engine.get_message::<LogState>(GROUP, STATE_KEY)
        })?;
        match state {
            Some(state) => {
                log.head = decode_state(state)?;
                if expected_epoch.is_some_and(|epoch| epoch != log.head.epoch) {
                    return Err(LogError::EpochMismatch);
                }
                log.validate_indexes()?;
            }
            None => {
                if (existed_nonempty
                    && matches!(initialization, MetadataInitialization::FreshDirectory))
                    || !log.call("inspect groups", |engine| Ok(engine.is_empty()))?
                {
                    return Err(LogError::Corrupt("nonempty log has no runtime metadata"));
                }
                log.head.epoch = expected_epoch.unwrap_or_else(Uuid::new_v4);
                let mut batch = LogBatch::default();
                put_state(&mut batch, log.head)?;
                log.call("initialize state", |engine| engine.write(&mut batch, true))?;
            }
        }
        Ok(log)
    }
}
