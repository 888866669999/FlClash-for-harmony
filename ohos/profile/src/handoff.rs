use super::{Failure, Store, open_directory};
use std::fs::File;
use std::io::ErrorKind;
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

fn load(dir: &Path) -> Result<Store, Failure> {
    match dir.join("draft").symlink_metadata() {
        Ok(meta) if !meta.is_file() => return Err(Failure::Corrupt),
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    Store::load(dir)
}

pub(crate) fn prepare(root: &Path, owner: Uuid) -> Result<u32, Failure> {
    let (dir, _lock) = lock(root)?;
    let store = load(&dir)?;
    let revision = store.revision;
    Ok(store
        .commit(&dir, "import", revision, source(owner).as_bytes())?
        .revision)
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
        if draft.revision != self.revision || draft.current != source(self.owner).as_bytes() {
            return Err(Failure::Stale);
        }
        Ok(draft.current)
    }
}
