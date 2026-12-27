use crate::store::{Failure, create_private_dir, open_directory, sync_dir};
use std::fs::{self, File};
use std::io::ErrorKind;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

// Closing a session does not stop Concord. Keep the lock outside its disposable home until process exit.
pub(super) struct RuntimeHome {
    home: PathBuf,
    _lock: File,
    #[cfg(unix)]
    directory: File,
}

impl RuntimeHome {
    pub(super) fn acquire(root: &Path) -> Result<Self, Failure> {
        let (directory, lock) = open_directory(root, "profile-runtime")?;
        lock.try_lock().map_err(|_| Failure::Storage)?;
        let home = directory.join("trial");
        match home.symlink_metadata() {
            Ok(meta) if meta.is_dir() => fs::remove_dir_all(&home)?,
            Ok(_) => return Err(Failure::Storage),
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
        create_private_dir(&home)?;
        sync_dir(&directory)?;
        Ok(Self {
            #[cfg(unix)]
            directory: File::open(&home)?,
            home,
            _lock: lock,
        })
    }

    pub(super) fn check(&self, root: &Path) -> Result<(), Failure> {
        if self.home != root.join("profile-runtime/trial") {
            return Err(Failure::Stale);
        }
        let meta = self.home.symlink_metadata()?;
        if !meta.is_dir() {
            return Err(Failure::Storage);
        }
        #[cfg(unix)]
        {
            let prior = self.directory.metadata()?;
            if (meta.dev(), meta.ino()) != (prior.dev(), prior.ino()) {
                return Err(Failure::Storage);
            }
        }
        Ok(())
    }
}
