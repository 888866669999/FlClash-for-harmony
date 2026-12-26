mod inspect;
mod store;

use inspect::{MAX_BYTES, Problem};
use std::ffi::{CStr, c_char};
use std::path::Path;
use store::{Failure, Summary};

fn response(result: Result<Summary, Failure>) -> String {
    match result {
        Ok(summary) => {
            let counts = summary.counts;
            return format!(
                "{}:{}:{}:{}:{}",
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
        Err(Failure::Storage) => "storage",
        Err(Failure::Corrupt) => "corrupt",
        Err(Failure::Stale) => "stale",
    }
    .to_owned()
}

/// # Safety
/// The worker owns two terminated UTF-8 strings, `length` readable bytes (nullable when empty)
/// and a disjoint `capacity`-byte output buffer (at least 45 bytes for four u32s, separators and a flag).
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
        let result = response(store::transact(Path::new(root), operation, expected, bytes));
        if result.len() > capacity {
            return 0;
        }
        unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), output, result.len()) };
        result.len()
    })
    .unwrap_or(0)
}
