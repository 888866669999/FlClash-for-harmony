mod candidate;
mod inspect;
mod inventory;
#[cfg(any(test, feature = "apply-lab"))]
mod journal;
mod store;

use candidate::Reason;
use inspect::{MAX_BYTES, Problem};
use std::ffi::{CStr, c_char};
use std::path::Path;
use store::{Failure, Summary};

const PROFILE_RESPONSE: usize = 416 + 32 * (1 + 64 * 3);

fn response(result: Result<Summary, Failure>) -> String {
    match result {
        Ok(summary) => {
            let counts = summary.counts;
            let mut reply = format!(
                "{}{}:{}:{}:{}:{}",
                if summary.previewed { "preview:" } else { "" },
                summary.revision,
                counts.proxies,
                counts.groups,
                counts.rules,
                u8::from(summary.previous)
            );
            if let Some(selection) = summary.selection {
                use std::fmt::Write;
                write!(reply, ":{}", selection.selected).unwrap();
                for (i, (id, _)) in selection.profiles.iter().enumerate() {
                    let separator = if i == 0 { ':' } else { ',' };
                    write!(reply, "{separator}{id}").unwrap();
                }
                if selection.profiles.iter().any(|(_, name)| !name.is_empty()) {
                    reply.reserve(PROFILE_RESPONSE - reply.len());
                    for (_, name) in selection.profiles {
                        reply.push('\n');
                        reply.push_str(&name);
                    }
                }
            }
            return reply;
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
        Err(Failure::Full) => "full",
        Err(Failure::Name) => "name",
    }
    .to_owned()
}

/// # Safety
/// The worker owns two terminated UTF-8 strings, `length` readable bytes (nullable when empty)
/// and a disjoint `capacity`-byte output buffer (6592 bytes including up to 32 profile names).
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
    if capacity < PROFILE_RESPONSE {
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
            |root, op, rev, bytes| match op {
                "nodes" | "groups" | "members" => store::inventory(root, op, rev, bytes)
                    .unwrap_or_else(|error| response(Err(error))),
                _ => response(store::transact(root, op, rev, bytes)),
            },
        )
    }
}

#[cfg(feature = "apply-lab")]
/// # Safety
/// The same pointer contract as `flclash_profile` applies, with 64 bytes of output space.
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
        let result = zeroize::Zeroizing::new(run(Path::new(root), operation, expected, bytes));
        if result.len() > capacity {
            return 0;
        }
        unsafe { std::ptr::copy_nonoverlapping(result.as_ptr(), output, result.len()) };
        result.len()
    })
    .unwrap_or(0)
}
