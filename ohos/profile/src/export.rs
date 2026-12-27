use super::{Failure, lock_profiles, vault};
use std::fs::File;
use std::io::{self, Seek, Write};
use std::path::Path;

fn write_document(mut file: File, bytes: &[u8]) -> io::Result<()> {
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() != 0 || file.stream_position()? != 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    file.try_lock().map_err(io::Error::from)?;
    if file.metadata()?.len() != 0 {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    if result.is_err() {
        if let (Ok(pos), Ok(meta)) = (file.stream_position(), file.metadata())
            && pos > 0
            && pos == meta.len()
            && pos <= bytes.len() as u64
        {
            let _ = file.set_len(0).and_then(|_| file.sync_all());
        }
        return result;
    }
    if file.metadata()?.len() != bytes.len() as u64 {
        return Err(io::ErrorKind::WriteZero.into());
    }
    Ok(())
}

pub(super) fn save(root: &Path, expected: u32, file: File) -> Result<bool, Failure> {
    let (directory, _lock) = lock_profiles(root)?;
    let bytes = vault::current(&directory, expected)?;
    Ok(write_document(file, &bytes).is_ok())
}

#[cfg(unix)]
/// # Safety
/// The caller transfers a live duplicate fd and provides root and output as in `flclash_profile`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn flclash_profile_export(
    root: *const std::ffi::c_char,
    expected: u32,
    fd: i32,
    output: *mut u8,
    capacity: usize,
) -> usize {
    use std::os::fd::FromRawFd;
    if fd < 3 {
        return 0;
    }
    let file = unsafe { File::from_raw_fd(fd) };
    unsafe {
        crate::invoke(
            root,
            c"export".as_ptr(),
            expected,
            std::ptr::null(),
            0,
            output,
            capacity,
            |root, _, revision, _| match save(root, revision, file) {
                Ok(true) => format!("ok:{revision}"),
                Ok(false) => "export".to_owned(),
                Err(error) => crate::response(Err(error)),
            },
        )
    }
}
