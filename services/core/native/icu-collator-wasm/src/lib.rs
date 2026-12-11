use core::cell::UnsafeCell;
use core::str;
use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use icu_locale_core::locale;

const COLLATION_VERSION: &[u8] = b"icu4x-2.4.1/zh-CN/kn-primary/v1";

struct State {
    collator: Option<CollatorBorrowed<'static>>,
    input: Vec<u8>,
    output: Vec<u8>,
}

struct SyncCell(UnsafeCell<State>);
// WebAssembly linear memory executes single-threaded per instance.
unsafe impl Sync for SyncCell {}

static STATE: SyncCell = SyncCell(UnsafeCell::new(State {
    collator: None,
    input: Vec::new(),
    output: Vec::new(),
}));

fn state_mut() -> &'static mut State {
    // SAFETY: Each WASM instance is single-threaded and exported functions never re-enter.
    unsafe { &mut *STATE.0.get() }
}

fn collator_ref(state: &mut State) -> Result<&CollatorBorrowed<'static>, ()> {
    if state.collator.is_none() {
        let mut prefs = CollatorPreferences::from(locale!("zh-CN"));
        prefs.numeric_ordering = Some(CollationNumericOrdering::True);
        let mut options = CollatorOptions::default();
        options.strength = Some(Strength::Primary);
        let built = Collator::try_new(prefs, options).map_err(|_| ())?;
        state.collator = Some(built);
    }
    Ok(state.collator.as_ref().unwrap())
}

/// Ensures the internal collator is initialized. Returns 0 on success, non-zero on error.
#[unsafe(no_mangle)]
pub extern "C" fn init_collator() -> i32 {
    let state = state_mut();
    match collator_ref(state) {
        Ok(_) => 0,
        Err(_) => -1,
    }
}

/// Returns a pointer to a writable UTF-8 input buffer of at least `len` bytes.
#[unsafe(no_mangle)]
pub extern "C" fn input_buf_ptr(len: usize) -> *mut u8 {
    let state = state_mut();
    state.input.resize(len, 0);
    state.input.as_mut_ptr()
}

/// Computes the ICU4X primary + numeric Chinese sort key for `input[..in_len]`.
/// Returns the output byte length (>= 0), or a negative error code on invalid UTF-8 / failure.
#[unsafe(no_mangle)]
pub extern "C" fn write_sort_key(in_len: usize) -> i32 {
    let state = state_mut();
    if in_len > state.input.len() {
        return -2;
    }
    if collator_ref(state).is_err() {
        return -1;
    }
    let text = match str::from_utf8(&state.input[..in_len]) {
        Ok(valid) => valid,
        Err(_) => return -3,
    };
    state.output.clear();
    let collator = state.collator.as_ref().unwrap();
    if collator.write_sort_key_to(text, &mut state.output).is_err() {
        return -4;
    }
    state.output.len() as i32
}

/// Returns a pointer to the most recently written sort key bytes.
#[unsafe(no_mangle)]
pub extern "C" fn output_buf_ptr() -> *const u8 {
    state_mut().output.as_ptr()
}

/// Returns a pointer to the fixed collation version identifier bytes.
#[unsafe(no_mangle)]
pub extern "C" fn version_ptr() -> *const u8 {
    COLLATION_VERSION.as_ptr()
}

/// Returns the byte length of the fixed collation version identifier.
#[unsafe(no_mangle)]
pub extern "C" fn version_len() -> usize {
    COLLATION_VERSION.len()
}
