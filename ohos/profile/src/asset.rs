use super::{Failure, Path, Record};

#[cfg(all(target_env = "ohos", not(test)))]
mod platform {
    use super::super::RECORD_SIZE;
    use super::*;

    unsafe extern "C" {
        fn flclash_asset_read(out: *mut u8, size: usize) -> i32;
        fn flclash_asset_write(data: *const u8, size: usize, create: bool) -> bool;
    }

    pub(crate) fn read(_: &Path) -> Result<Option<Record>, Failure> {
        let mut record = Record::new([0; RECORD_SIZE]);
        match unsafe { flclash_asset_read(record.as_mut_ptr(), record.len()) } {
            0 => Ok(Some(record)),
            1 => Ok(None),
            _ => Err(Failure::Vault),
        }
    }

    pub(crate) fn write(_: &Path, record: &Record, create: bool) -> Result<(), Failure> {
        unsafe { flclash_asset_write(record.as_ptr(), record.len(), create) }
            .then_some(())
            .ok_or(Failure::Vault)
    }
}

#[cfg(not(any(test, target_env = "ohos")))]
mod platform {
    use super::*;

    pub(crate) fn read(_: &Path) -> Result<Option<Record>, Failure> {
        Err(Failure::Vault)
    }

    pub(crate) fn write(_: &Path, _: &Record, _: bool) -> Result<(), Failure> {
        Err(Failure::Vault)
    }
}

#[cfg(test)]
#[path = "mock_asset.rs"]
pub(super) mod platform;

pub(super) use platform::{read, write};
