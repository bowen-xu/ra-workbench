//! Cooperative per-page timeout and cancellation guard for the PDF pipeline.
//!
//! Each page gets its own active work budget (`PageClock`). Waiting in a
//! deferred queue for a shared mutex (such as TableFormer) does not consume
//! that page's budget; only active rendering, OCR, layout, TableFormer and
//! assembly work for the page is charged against it.

#[cfg(feature = "ml")]
use crate::PdfError;
#[cfg(feature = "ml")]
use std::{
    cell::RefCell,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

#[cfg(feature = "ml")]
#[derive(Clone)]
pub(crate) struct PageBudget {
    pub page: usize,
    pub timeout_ms: u64,
    pub deadline: Option<Instant>,
    pub cancel: Option<Arc<AtomicBool>>,
    pub abort: Option<Arc<AtomicBool>>,
}

#[cfg(feature = "ml")]
impl PageBudget {
    pub(crate) fn check(&self) -> Result<(), PdfError> {
        if self
            .cancel
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::Acquire))
        {
            return Err(PdfError::Cancelled);
        }
        if self
            .abort
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::Acquire))
        {
            return Err(PdfError::Cancelled);
        }
        if let Some(deadline) = self.deadline {
            if Instant::now() >= deadline {
                return Err(PdfError::PageTimeout {
                    page: self.page,
                    timeout_ms: self.timeout_ms,
                });
            }
        }
        Ok(())
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.check().is_err()
    }
}

#[cfg(feature = "ml")]
#[derive(Clone)]
pub(crate) struct PageClock {
    page: usize,
    budget: Option<Duration>,
    spent: Duration,
    cancel: Option<Arc<AtomicBool>>,
    abort: Option<Arc<AtomicBool>>,
}

#[cfg(feature = "ml")]
impl PageClock {
    pub(crate) fn new(
        page_index: usize,
        budget: Option<Duration>,
        cancel: Option<Arc<AtomicBool>>,
        abort: Option<Arc<AtomicBool>>,
    ) -> Self {
        Self {
            page: page_index + 1,
            budget,
            spent: Duration::ZERO,
            cancel,
            abort,
        }
    }

    pub(crate) fn unlimited(page_index: usize) -> Self {
        Self::new(page_index, None, None, None)
    }

    pub(crate) fn charge(&mut self, elapsed: Duration) {
        self.spent = self.spent.saturating_add(elapsed);
    }

    pub(crate) fn timeout_ms(&self) -> u64 {
        self.budget
            .map(|b| b.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0)
    }

    pub(crate) fn check(&self) -> Result<(), PdfError> {
        if self
            .cancel
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::Acquire))
        {
            return Err(PdfError::Cancelled);
        }
        if self
            .abort
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::Acquire))
        {
            return Err(PdfError::Cancelled);
        }
        if let Some(budget) = self.budget {
            if self.spent >= budget {
                return Err(PdfError::PageTimeout {
                    page: self.page,
                    timeout_ms: self.timeout_ms(),
                });
            }
        }
        Ok(())
    }

    pub(crate) fn run<T>(&mut self, f: impl FnOnce() -> Result<T, PdfError>) -> Result<T, PdfError> {
        self.check()?;
        let started = Instant::now();
        let deadline = self
            .budget
            .map(|budget| started + budget.saturating_sub(self.spent));
        let _guard = enter(PageBudget {
            page: self.page,
            timeout_ms: self.timeout_ms(),
            deadline,
            cancel: self.cancel.clone(),
            abort: self.abort.clone(),
        });
        let result = f();
        self.spent = self.spent.saturating_add(started.elapsed());
        match result {
            Ok(value) => {
                self.check()?;
                Ok(value)
            }
            Err(err) => {
                if matches!(err, PdfError::Cancelled | PdfError::PageTimeout { .. }) {
                    Err(err)
                } else if let Err(guard_err) = self.check() {
                    Err(guard_err)
                } else {
                    Err(err)
                }
            }
        }
    }
}

#[cfg(feature = "ml")]
thread_local! {
    static CURRENT: RefCell<Option<PageBudget>> = const { RefCell::new(None) };
}

#[cfg(feature = "ml")]
pub(crate) struct ScopeGuard {
    previous: Option<PageBudget>,
}

#[cfg(feature = "ml")]
impl Drop for ScopeGuard {
    fn drop(&mut self) {
        CURRENT.with(|slot| {
            *slot.borrow_mut() = self.previous.take();
        });
    }
}

#[cfg(feature = "ml")]
pub(crate) fn enter(budget: PageBudget) -> ScopeGuard {
    let previous = CURRENT.with(|slot| slot.borrow_mut().replace(budget));
    ScopeGuard { previous }
}

#[cfg(feature = "ml")]
pub(crate) fn current() -> Option<PageBudget> {
    CURRENT.with(|slot| slot.borrow().clone())
}

#[cfg(feature = "ml")]
pub(crate) fn check() -> Result<(), PdfError> {
    CURRENT.with(|slot| {
        if let Some(budget) = slot.borrow().as_ref() {
            budget.check()
        } else {
            Ok(())
        }
    })
}

#[cfg(feature = "ml")]
pub(crate) fn is_stopped() -> bool {
    check().is_err()
}
