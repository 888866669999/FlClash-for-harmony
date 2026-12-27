mod candidate;
mod inspect;
#[cfg(any(test, feature = "apply-lab"))]
mod journal;
mod store;

use candidate::Reason;
use inspect::{MAX_BYTES, Problem};
use std::ffi::{CStr, c_char};
use std::path::Path;
use store::{Failure, Summary};

fn response(result: Result<Summary, Failure>) -> String {
    match result {
        Ok(summary) => {
            let counts = summary.counts;
            return format!(
                "{}{}:{}:{}:{}:{}",
                if summary.previewed { "preview:" } else { "" },
                summary.revision,
                counts.proxies,
                counts.groups,
                counts.rules,
                u8::from(summary.previous)
            );
        }
        Err(Failure::Invalid(problem)) => match problem {
            Problem::Size => "size",
            Problem::Encoding => "encoding",
            Problem::Syntax => "syntax",
            Problem::Unsupported => "unsupported",
            Problem::Duplicate => "duplicate",
            Problem::Limit => "limit",
        },
        Err(Failure::Candidate(reason)) => match reason {
            Reason::Scope => "scope",
            Reason::Node => "node",
            Reason::Group => "group",
        },
        Err(Failure::Vault) => "vault",
        Err(Failure::Legacy) => "legacy",
        Err(Failure::Storage) => "storage",
        Err(Failure::Corrupt) => "corrupt",
        Err(Failure::Stale) => "stale",
    }
    .to_owned()
}

/// # Safety
/// The worker owns two terminated UTF-8 strings, `length` readable bytes (nullable when empty)
/// and a disjoint `capacity`-byte output buffer (45 bytes for updates, 53 with the preview prefix).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn flclash_profile(
    root: *const c_char,
    operation: *const c_char,
    expected: u32,
    input: *const u8,
    length: usize,
    output: *mut u8,
    capacity: usize,
) -> usize {
    unsafe {
        invoke(
            root,
            operation,
            expected,
            input,
            length,
            output,
            capacity,
            |root, op, rev, bytes| response(store::transact(root, op, rev, bytes)),
        )
    }
}

#[cfg(feature = "apply-lab")]
/// # Safety
/// The same buffer contract as `flclash_profile` applies, with 64 bytes of output space.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn flclash_profile_trial(
    root: *const c_char,
    operation: *const c_char,
    expected: u32,
    input: *const u8,
    length: usize,
    output: *mut u8,
    capacity: usize,
) -> usize {
    if capacity < 64 || length > 101 {
        return 0;
    }
    unsafe {
        invoke(
            root,
            operation,
            expected,
            input,
            length,
            output,
            capacity,
            |root, op, rev, bytes| journal::request(root, op, rev, bytes).unwrap_or_default(),
        )
    }
}

#[allow(clippy::too_many_arguments)]
unsafe fn invoke(
    root: *const c_char,
    operation: *const c_char,
    expected: u32,
    input: *const u8,
    length: usize,
    output: *mut u8,
    capacity: usize,
    run: impl FnOnce(&Path, &str, u32, &[u8]) -> String + std::panic::UnwindSafe,
) -> usize {
    if root.is_null()
        || operation.is_null()
        || output.is_null()
        || capacity < 45
        || (input.is_null() && length != 0)
        || length > MAX_BYTES
    {
        return 0;
    }
    std::panic::catch_unwind(|| {
        let (Ok(root), Ok(operation)) = (
            unsafe { CStr::from_ptr(root) }.to_str(),
            unsafe { CStr::from_ptr(operation) }.to_str(),
        ) else {
            return 0;
        };
        let bytes = if length == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(input, length) }
        };
        let result = run(Path::new(root), operation, expected, bytes);
        if result.len() > capacity {
            return 0;
        }
        unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), output, result.len()) };
        result.len()
    })
    .unwrap_or(0)
}
