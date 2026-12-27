use super::{
    Failure, MAX_PAYLOAD, Store, discard_temp, open_directory, read_bounded, replace_checked,
};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(crate) const SOURCE: &str = include_str!("../fixtures/sample.yaml");

fn source(owner: Uuid) -> String {
    format!("# {owner}\n{}", SOURCE.replace("port: 443", "port: 8443"))
}

fn lock(root: &Path) -> Result<(PathBuf, File), Failure> {
    let (dir, file) = open_directory(root, "profile-handoff")?;
    file.try_lock().map_err(|_| Failure::Storage)?;
    Ok((dir, file))
}

pub(super) fn load(dir: &Path) -> Result<Store, Failure> {
    discard_temp(&dir.join("draft.tmp"))?;
    let Some(bytes) = read_bounded(&dir.join("draft"), MAX_PAYLOAD + 32)? else {
        return Ok(Store::default());
    };
    let (payload, checksum) = bytes.split_at(bytes.len().saturating_sub(32));
    if Sha256::digest(payload).as_slice() != checksum {
        return Err(Failure::Corrupt);
    }
    Store::decode(payload)
}

pub(super) fn save(dir: &Path, store: &Store) -> Result<(), Failure> {
    Ok(replace_checked(
        dir,
        &dir.join("draft"),
        &dir.join("draft.tmp"),
        &store.encode(),
    )?)
}

pub(crate) fn prepare(root: &Path, owner: Uuid) -> Result<u32, Failure> {
    let (dir, _lock) = lock(root)?;
    let mut store = load(&dir)?;
    let revision = store.revision;
    store.update("import", revision, source(owner).as_bytes())?;
    if store.revision != revision {
        save(&dir, &store)?;
    }
    Ok(store.revision)
}

pub(crate) struct Handoff {
    pub owner: Uuid,
    revision: u32,
    dir: PathBuf,
    _lock: File,
}

impl Handoff {
    pub fn acquire(root: &Path, owner: Uuid, revision: u32) -> Result<Self, Failure> {
        if revision == 0 {
            return Err(Failure::Stale);
        }
        let (dir, file) = lock(root)?;
        let lease = Self {
            owner,
            revision,
            dir,
            _lock: file,
        };
        lease.read()?;
        Ok(lease)
    }

    pub fn read(&self) -> Result<Vec<u8>, Failure> {
        let draft = load(&self.dir)?;
        if draft.revision != self.revision
            || draft.current.as_slice() != source(self.owner).as_bytes()
        {
            return Err(Failure::Stale);
        }
        Ok(draft.current.to_vec())
    }
}
