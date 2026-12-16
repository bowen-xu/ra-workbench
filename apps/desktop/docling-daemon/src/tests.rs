use super::*;
use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use research_docling_runtime::{ENGINE_COMMIT, ENGINE_VERSION, ModelFile, REQUIRED_FILES};
use tower::ServiceExt;
fn state_with_cache(cache_dir: PathBuf) -> Arc<State> {
    let files = REQUIRED_FILES
        .iter()
        .copied()
        .chain(["licenses/NOTICE"])
        .map(|path| ModelFile {
            path: path.into(),
            sha256: "a".repeat(64),
            size_bytes: 1,
        })
        .collect();
    Arc::new(State {
        token: "fixture-token".into(),
        instance: "fixture-instance".into(),
        model: ModelManifest {
            schema_version: 1,
            engine_version: ENGINE_VERSION.into(),
            engine_commit: ENGINE_COMMIT.into(),
            precision: "fp32".into(),
            version: "fixture".into(),
            files,
        },
        lifecycle: Mutex::new(Lifecycle {
            leases: HashMap::new(),
            requests: 0,
            idle: None,
            draining: false,
        }),
        pipeline: PipelineSlot::ready(docling_pdf::Pipeline::new().unwrap()),
        tasks: conversion_tasks::Tasks::default(),
        page_cache: page_cache::PageCacheStore::new(cache_dir),
        inference: Arc::new(tokio::sync::Semaphore::new(1)),
        shutdown: Notify::new(),
        control: control::Control::default(),
    })
}

fn state() -> Arc<State> {
    let dir = std::env::temp_dir().join(format!("docling-test-cache-{}", Uuid::new_v4()));
    state_with_cache(dir)
}

#[tokio::test]
async fn manual_shutdown_authenticates_cancels_all_owners_and_rejects_late_admission() {
    let state = state();
    let first = state.tasks.register("first", "client-a").unwrap();
    let second = state.tasks.register("second", "client-b").unwrap();
    state.lifecycle.lock().unwrap().requests = 2;
    let app = service::router(state.clone());
    let request = |auth: bool| {
        let mut request = Request::builder()
            .method("POST")
            .uri("/local-service/v1/shutdown");
        if auth {
            request = request.header("X-Api-Key", "fixture-token");
        }
        request.body(Body::empty()).unwrap()
    };
    assert_eq!(
        app.clone().oneshot(request(false)).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(!state.control.stopping());
    let response = app.clone().oneshot(request(true)).await.unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let body = axum::body::to_bytes(response.into_body(), 8192)
        .await
        .unwrap();
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["operationId"], state.control.operation_id().unwrap());
    assert!(state.lifecycle.lock().unwrap().draining);
    assert!(first.cancel.load(std::sync::atomic::Ordering::Acquire));
    assert!(second.cancel.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(state.snapshot().unwrap()["state"], "draining");
    let repeated = app.clone().oneshot(request(true)).await.unwrap();
    let bytes = axum::body::to_bytes(repeated.into_body(), 8192)
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["operationId"],
        body["operationId"]
    );
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/convert/source")
                .header("X-Api-Key", "fixture-token")
                .header("Content-Type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn model_cleanup_shutdown_requires_authentication_and_no_clients_or_requests() {
    let state = state();
    let app = service::router(state.clone());
    let request = |authorized: bool| {
        let mut request = Request::builder()
            .method("POST")
            .uri("/local-service/v1/shutdown-idle");
        if authorized {
            request = request.header("X-Api-Key", "fixture-token");
        }
        request.body(Body::empty()).unwrap()
    };
    assert_eq!(
        app.clone().oneshot(request(false)).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    state.lifecycle.lock().unwrap().requests = 1;
    assert_eq!(
        app.clone().oneshot(request(true)).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    state.lifecycle.lock().unwrap().requests = 0;
    state.lifecycle.lock().unwrap().leases.insert(
        "other".into(),
        Lease {
            client: "other".into(),
            seen: Instant::now(),
        },
    );
    assert_eq!(
        app.clone().oneshot(request(true)).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    assert!(!state.lifecycle.lock().unwrap().draining);
    state.lifecycle.lock().unwrap().leases.clear();
    assert_eq!(
        app.oneshot(request(true)).await.unwrap().status(),
        StatusCode::OK
    );
    assert!(state.lifecycle.lock().unwrap().draining);
}
#[tokio::test]
async fn status_and_conversion_require_authentication_and_live_lease() {
    let state = state();
    let app = service::router(state.clone());
    let reply = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/local-service/v1/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reply.status(), StatusCode::UNAUTHORIZED);
    let reply = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/local-service/v1/status")
                .header("X-Api-Key", "fixture-token")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reply.status(), StatusCode::OK);
    let reply = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v1/convert/source")
                .header("Content-Type", "application/json")
                .header("X-Api-Key", "fixture-token")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reply.status(), StatusCode::CONFLICT);
    assert_eq!(state.lifecycle.lock().unwrap().requests, 0);
}
#[test]
fn heartbeat_expiry_removes_only_stale_leases_and_keeps_active_work() {
    let state = state();
    {
        let mut life = state.lifecycle.lock().unwrap();
        life.requests = 1;
        life.leases.insert(
            "old".into(),
            Lease {
                client: "old-client".into(),
                seen: Instant::now() - Duration::from_secs(31),
            },
        );
        life.leases.insert(
            "live".into(),
            Lease {
                client: "live-client".into(),
                seen: Instant::now(),
            },
        );
    }
    let snapshot = state.snapshot().unwrap();
    assert_eq!(snapshot["activeClientCount"], 1);
    assert_eq!(snapshot["activeRequestCount"], 1);
}

#[tokio::test]
async fn queued_conversion_cancels_without_waiting_for_the_inference_slot() {
    let state = state();
    state.lifecycle.lock().unwrap().leases.insert(
        "lease-a".into(),
        Lease {
            client: "fixture".into(),
            seen: Instant::now(),
        },
    );
    let _busy = state.inference.clone().acquire_owned().await.unwrap();
    let app = service::router(state.clone());
    let id = Uuid::new_v4().to_string();
    let request = Request::builder()
        .method("POST")
        .uri("/v1/convert/source")
        .header("X-Api-Key", "fixture-token")
        .header("X-Docling-Lease-Id", "lease-a")
        .header("X-Docling-Request-Id", &id)
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({"sources":[{"kind":"file","base64_string":"JVBERi1maXh0dXJl"}]}).to_string(),
        ))
        .unwrap();
    let conversion = tokio::spawn(app.clone().oneshot(request));
    while state.lifecycle.lock().unwrap().requests == 0 {
        tokio::task::yield_now().await;
    }
    let cancel = Request::builder()
        .method("DELETE")
        .uri(format!("/local-service/v1/conversions/{id}"))
        .header("X-Api-Key", "fixture-token")
        .header("X-Docling-Lease-Id", "lease-a")
        .body(Body::empty())
        .unwrap();
    assert_eq!(app.oneshot(cancel).await.unwrap().status(), StatusCode::OK);
    let response = tokio::time::timeout(Duration::from_secs(1), conversion)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::GONE);
    assert_eq!(state.lifecycle.lock().unwrap().requests, 0);
}

#[tokio::test]
async fn conversion_control_requires_authentication_and_the_owning_live_lease() {
    let state = state();
    for id in ["lease-a", "lease-b"] {
        state.lifecycle.lock().unwrap().leases.insert(
            id.into(),
            Lease {
                client: id.into(),
                seen: Instant::now(),
            },
        );
    }
    let id = Uuid::new_v4().to_string();
    let task = state.tasks.register(&id, "lease-a").unwrap();
    let app = service::router(state);
    let request = |token: &str, lease: &str| {
        Request::builder()
            .method("DELETE")
            .uri(format!("/local-service/v1/conversions/{id}"))
            .header("X-Api-Key", token)
            .header("X-Docling-Lease-Id", lease)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        app.clone()
            .oneshot(request("wrong", "lease-a"))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        app.clone()
            .oneshot(request("fixture-token", "lease-b"))
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
    assert!(!task.cancel.load(std::sync::atomic::Ordering::Acquire));
    assert_eq!(
        app.oneshot(request("fixture-token", "lease-a"))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert!(task.cancel.load(std::sync::atomic::Ordering::Acquire));
}

fn build_synthetic_pdf(pages: &[&str]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = vec![0usize];
    let push_obj = |out: &mut Vec<u8>, offsets: &mut Vec<usize>, id: usize, body: &str| {
        offsets.push(out.len());
        out.extend_from_slice(format!("{id} 0 obj\n{body}\nendobj\n").as_bytes());
    };
    let page_count = pages.len();
    let kids: Vec<String> = (0..page_count)
        .map(|i| format!("{} 0 R", 4 + i * 2))
        .collect();
    push_obj(&mut out, &mut offsets, 1, "<< /Type /Catalog /Pages 2 0 R >>");
    push_obj(
        &mut out,
        &mut offsets,
        2,
        &format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            page_count
        ),
    );
    push_obj(
        &mut out,
        &mut offsets,
        3,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    );
    for (i, text) in pages.iter().enumerate() {
        let page_id = 4 + i * 2;
        let content_id = 5 + i * 2;
        let stream = format!("BT /F1 12 Tf 72 720 Td ({text}) Tj ET");
        push_obj(
            &mut out,
            &mut offsets,
            page_id,
            &format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>"
            ),
        );
        push_obj(
            &mut out,
            &mut offsets,
            content_id,
            &format!(
                "<< /Length {} >>\nstream\n{stream}\nendstream",
                stream.len()
            ),
        );
    }
    let xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for offset in offsets.iter().skip(1) {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    out
}

#[tokio::test]
async fn page_cache_endpoint_authenticates_and_skips_active_documents() {
    let dir = tempfile::tempdir().unwrap();
    let state = state_with_cache(dir.path().to_path_buf());
    let sample_out: docling_pdf::PageOut = (
        vec![docling_core::Node::Paragraph {
            text: "cached paragraph".into(),
        }],
        vec![],
        docling_core::PageConfidence::default(),
        None,
    );
    let active_key = page_cache::doc_key(b"%PDF-1.4 active", "exec-id");
    let idle_key = page_cache::doc_key(b"%PDF-1.4 idle", "exec-id");
    let (active_cache, _active_guard) = state.page_cache.open_doc(active_key.clone()).unwrap();
    docling_pdf::PageCache::save(active_cache.as_ref(), 0, &sample_out).unwrap();
    {
        let (idle_cache, _idle_guard) = state.page_cache.open_doc(idle_key.clone()).unwrap();
        docling_pdf::PageCache::save(idle_cache.as_ref(), 0, &sample_out).unwrap();
    }
    let app = service::router(state.clone());
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/local-service/v1/page-cache")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let cleared = app
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/local-service/v1/page-cache")
                .header("X-Api-Key", "fixture-token")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cleared.status(), StatusCode::OK);
    let body: serde_json::Value =
        serde_json::from_slice(&axum::body::to_bytes(cleared.into_body(), 8192).await.unwrap())
            .unwrap();
    assert!(body["deletedBytes"].as_u64().unwrap() > 0);
    assert_eq!(body["deletedFileCount"].as_u64().unwrap(), 1);
    assert_eq!(body["skippedActiveCount"].as_u64().unwrap(), 1);
    assert!(docling_pdf::PageCache::load(active_cache.as_ref(), 0).is_some());
    assert!(!dir.path().join(&idle_key).exists());
}

#[test]
fn pipeline_page_cache_resumes_with_identical_output_and_enforces_per_page_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let store = page_cache::PageCacheStore::new(dir.path().to_path_buf());
    let pdf = build_synthetic_pdf(&["Page One Text", "Page Two Text", "Page Three Text"]);
    let key = page_cache::doc_key(&pdf, "test-identity");

    // 1. Fresh parse populates all 3 cached pages.
    let (doc_cache, _guard) = store.open_doc(key.clone()).unwrap();
    let mut pipeline = docling_pdf::Pipeline::new().unwrap().no_ocr(true);
    pipeline.set_page_cache(Some(doc_cache.clone()));
    let baseline = pipeline
        .convert_outcome(&pdf, None, "synthetic.pdf")
        .unwrap();
    assert_eq!(doc_cache.cached_page_count(), 3);
    let baseline_json = baseline.document.export_to_json_value();

    // 2. Remove page 2 from cache (simulating partial completion before interruption),
    //    then resume and confirm identical output plus restored cache.
    fs::remove_file(dir.path().join(&key).join("page-000001.json")).unwrap();
    assert_eq!(doc_cache.cached_page_count(), 2);
    let progress_ticks = Arc::new(Mutex::new(Vec::<(usize, usize)>::new()));
    let ticks_clone = Arc::clone(&progress_ticks);
    pipeline.set_progress(Some(Arc::new(move |done, total| {
        ticks_clone.lock().unwrap().push((done, total));
    })));
    let resumed = pipeline
        .convert_outcome(&pdf, None, "synthetic.pdf")
        .unwrap();
    assert_eq!(resumed.document.export_to_json_value(), baseline_json);
    assert_eq!(doc_cache.cached_page_count(), 3);
    {
        let ticks = progress_ticks.lock().unwrap();
        assert_eq!(ticks.first().copied(), Some((2, 3)));
        assert_eq!(ticks.last().copied(), Some((3, 3)));
    }

    // 3. Full cache hit succeeds even with a 1ns per-page timeout because no page is re-run.
    pipeline.set_page_timeout(Some(Duration::from_nanos(1)));
    let from_cache = pipeline
        .convert_outcome(&pdf, None, "synthetic.pdf")
        .unwrap();
    assert_eq!(from_cache.document.export_to_json_value(), baseline_json);

    // 4. Removing page 2 under a 1ns per-page timeout triggers PageTimeout for page 2
    //    while preserving pages 1 and 3 on disk.
    fs::remove_file(dir.path().join(&key).join("page-000001.json")).unwrap();
    let err = pipeline
        .convert_outcome(&pdf, None, "synthetic.pdf")
        .unwrap_err();
    match err {
        docling_pdf::PdfError::PageTimeout { page, .. } => assert_eq!(page, 2),
        other => panic!("expected PageTimeout for page 2, got {other:?}"),
    }
    assert_eq!(doc_cache.cached_page_count(), 2);
}

#[test]
fn parallel_pipeline_page_cache_resumes_and_produces_identical_output() {
    let dir = tempfile::tempdir().unwrap();
    let store = page_cache::PageCacheStore::new(dir.path().to_path_buf());
    // 5 pages >= default parallel_min (4) exercises the multi-worker parallel path.
    let pdf = build_synthetic_pdf(&[
        "Parallel Page 1",
        "Parallel Page 2",
        "Parallel Page 3",
        "Parallel Page 4",
        "Parallel Page 5",
    ]);
    let key = page_cache::doc_key(&pdf, "parallel-test-identity");
    let (doc_cache, _guard) = store.open_doc(key.clone()).unwrap();
    let mut pipeline = docling_pdf::Pipeline::new().unwrap().no_ocr(true);
    pipeline.set_page_cache(Some(doc_cache.clone()));
    let baseline = pipeline
        .convert_outcome(&pdf, None, "parallel.pdf")
        .unwrap();
    assert_eq!(doc_cache.cached_page_count(), 5);
    let baseline_json = baseline.document.export_to_json_value();

    // Remove pages 2 and 4, verify parallel/serial resume restores exact output.
    fs::remove_file(dir.path().join(&key).join("page-000001.json")).unwrap();
    fs::remove_file(dir.path().join(&key).join("page-000003.json")).unwrap();
    let resumed = pipeline
        .convert_outcome(&pdf, None, "parallel.pdf")
        .unwrap();
    assert_eq!(resumed.document.export_to_json_value(), baseline_json);
    assert_eq!(doc_cache.cached_page_count(), 5);
}

#[tokio::test]
async fn conversion_reports_loading_models_stage_and_resumes_once_pipeline_is_ready() {
    let dir = tempfile::tempdir().unwrap();
    let files = REQUIRED_FILES
        .iter()
        .copied()
        .chain(["licenses/NOTICE"])
        .map(|path| ModelFile {
            path: path.into(),
            sha256: "a".repeat(64),
            size_bytes: 1,
        })
        .collect();
    let state = Arc::new(State {
        token: "fixture-token".into(),
        instance: "fixture-instance".into(),
        model: ModelManifest {
            schema_version: 1,
            engine_version: ENGINE_VERSION.into(),
            engine_commit: ENGINE_COMMIT.into(),
            precision: "fp32".into(),
            version: "fixture".into(),
            files,
        },
        lifecycle: Mutex::new(Lifecycle {
            leases: HashMap::from([(
                "lease-a".into(),
                Lease {
                    client: "fixture".into(),
                    seen: Instant::now(),
                },
            )]),
            requests: 0,
            idle: None,
            draining: false,
        }),
        pipeline: PipelineSlot::loading(),
        tasks: conversion_tasks::Tasks::default(),
        page_cache: page_cache::PageCacheStore::new(dir.path().to_path_buf()),
        inference: Arc::new(tokio::sync::Semaphore::new(1)),
        shutdown: Notify::new(),
        control: control::Control::default(),
    });
    let app = service::router(state.clone());
    let pdf = build_synthetic_pdf(&["Async Ready Page"]);
    let encoded = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &pdf);
    let id = Uuid::new_v4().to_string();
    let request = Request::builder()
        .method("POST")
        .uri("/v1/convert/source")
        .header("X-Api-Key", "fixture-token")
        .header("X-Docling-Lease-Id", "lease-a")
        .header("X-Docling-Request-Id", &id)
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({"sources":[{"kind":"file","base64_string":encoded}]}).to_string(),
        ))
        .unwrap();
    let conversion = tokio::spawn(app.clone().oneshot(request));
    // Wait until the conversion enters `loading_models`.
    loop {
        let reply = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/local-service/v1/conversions/{id}"))
                    .header("X-Api-Key", "fixture-token")
                    .header("X-Docling-Lease-Id", "lease-a")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        if reply.status() == StatusCode::OK {
            let body: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(reply.into_body(), 8192).await.unwrap())
                    .unwrap();
            if body["stage"] == "loading_models" {
                break;
            }
        }
        tokio::task::yield_now().await;
    }
    // Unblock model loading; conversion should proceed to completion.
    state
        .pipeline
        .set_ready(docling_pdf::Pipeline::new().unwrap().no_ocr(true));
    let response = tokio::time::timeout(Duration::from_secs(5), conversion)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: serde_json::Value =
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 65536).await.unwrap())
            .unwrap();
    assert_eq!(body["status"], "success");
}
