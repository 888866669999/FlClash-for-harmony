use crate::candidate::{self, Reason};
use crate::inspect::{Counts, MAX_BYTES, Problem, checked, inspect};
#[cfg(any(test, feature = "apply-lab"))]
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;
use zeroize::Zeroizing;

#[cfg(any(unix, test))]
#[path = "export.rs"]
mod export;

#[path = "vault.rs"]
mod vault;

#[cfg(any(test, feature = "apply-lab"))]
#[path = "handoff.rs"]
pub(crate) mod handoff;

const MAGIC: &[u8; 4] = b"FCP1";
const HEADER: usize = 16;
const MAX_PAYLOAD: usize = HEADER + 2 * MAX_BYTES;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Invalid(Problem),
    Candidate(Reason),
    Stale,
    Full,
    Name,
    Corrupt,
    Storage,
    Vault,
    Legacy,
}

impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Self::Storage
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Summary {
    pub revision: u32,
    pub counts: Counts,
    pub previous: bool,
    pub previewed: bool,
    pub selection: Option<Selection>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Selection {
    pub selected: u32,
    pub profiles: Vec<(u32, Zeroizing<String>)>,
}

#[derive(Default)]
struct Store {
    revision: u32,
    current: Zeroizing<Vec<u8>>,
    previous: Zeroizing<Vec<u8>>,
}

pub(crate) fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    options.mode(0o600);
    options
}

pub(crate) fn discard_temp(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn read_bounded(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, Failure> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(meta) if !meta.is_file() || meta.len() > limit as u64 => return Err(Failure::Corrupt),
        _ => {}
    }
    let mut data = Vec::new();
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)?;
    if data.len() > limit {
        return Err(Failure::Corrupt);
    }
    Ok(Some(data))
}

impl Store {
    fn decode(payload: &[u8]) -> Result<Self, Failure> {
        if payload.len() < HEADER || !payload.starts_with(MAGIC) {
            return Err(Failure::Corrupt);
        }
        let number =
            |offset: usize| u32::from_le_bytes(payload[offset..offset + 4].try_into().unwrap());
        let revision = number(4);
        let current = number(8) as usize;
        let previous = number(12) as usize;
        if revision == 0
            || current > MAX_BYTES
            || previous > MAX_BYTES
            || (previous != 0 && (current == 0 || revision < 2))
            || HEADER + current + previous != payload.len()
        {
            return Err(Failure::Corrupt);
        }
        let (current, previous) = payload[HEADER..].split_at(current);
        Ok(Self {
            revision,
            current: Zeroizing::new(current.to_vec()),
            previous: Zeroizing::new(previous.to_vec()),
        })
    }

    fn encode(&self) -> Zeroizing<Vec<u8>> {
        let mut data = Zeroizing::new(Vec::with_capacity(
            HEADER + self.current.len() + self.previous.len(),
        ));
        data.extend_from_slice(MAGIC);
        for number in [
            self.revision,
            self.current.len() as u32,
            self.previous.len() as u32,
        ] {
            data.extend_from_slice(&number.to_le_bytes());
        }
        data.extend_from_slice(&self.current);
        data.extend_from_slice(&self.previous);
        data
    }

    fn expect(&self, revision: u32) -> Result<(), Failure> {
        (self.revision == revision)
            .then_some(())
            .ok_or(Failure::Stale)
    }

    fn previous_counts(&self) -> Result<Option<Counts>, Failure> {
        if self.previous.is_empty() {
            return Ok(None);
        }
        inspect(&self.previous)
            .map(Some)
            .map_err(|_| Failure::Corrupt)
    }

    fn update(&mut self, operation: &str, expected: u32, input: &[u8]) -> Result<Summary, Failure> {
        if operation != "read" {
            self.expect(expected)?;
        }
        if operation != "import" && !input.is_empty() {
            return Err(Failure::Storage);
        }
        let (text, mut counts) = if self.current.is_empty() {
            ("", Counts::default())
        } else {
            checked(&self.current).map_err(|_| Failure::Corrupt)?
        };
        let previous = self.previous_counts()?;
        let changed = match operation {
            "read" => false,
            "preview" => {
                if self.current.is_empty() {
                    return Err(Failure::Stale);
                }
                candidate::derive(text, &counts).map_err(Failure::Candidate)?;
                false
            }
            "import" if input == self.current.as_slice() && !input.is_empty() => false,
            "import" => {
                counts = inspect(input).map_err(Failure::Invalid)?;
                self.previous =
                    std::mem::replace(&mut self.current, Zeroizing::new(input.to_vec()));
                true
            }
            "restore" => {
                counts = previous.ok_or(Failure::Stale)?;
                self.current = std::mem::take(&mut self.previous);
                true
            }
            "delete" => {
                counts = Counts::default();
                self.current = Zeroizing::default();
                self.previous = Zeroizing::default();
                true
            }
            _ => return Err(Failure::Storage),
        };
        if changed {
            self.revision = self.revision.checked_add(1).ok_or(Failure::Storage)?;
        }
        Ok(Summary {
            revision: self.revision,
            counts,
            previous: !self.previous.is_empty(),
            previewed: operation == "preview",
            selection: None,
        })
    }
}

pub(crate) fn sync_dir(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(directory)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

#[cfg(any(test, feature = "apply-lab"))]
pub(crate) fn replace_checked(
    directory: &Path,
    path: &Path,
    temp: &Path,
    data: &[u8],
) -> io::Result<()> {
    let mut checked = Vec::with_capacity(data.len() + 32);
    checked.extend_from_slice(data);
    checked.extend_from_slice(&Sha256::digest(data));
    replace(directory, path, temp, &checked)
}

fn replace(directory: &Path, path: &Path, temp: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = private_file().create_new(true).open(temp)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, path)?;
    sync_dir(directory)
}

pub(crate) fn create_private_dir(directory: &Path) -> io::Result<()> {
    let builder = &mut DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(directory)
}

pub(crate) fn open_directory(
    root: &Path,
    name: &str,
) -> Result<(std::path::PathBuf, File), Failure> {
    if !root.is_absolute()
        || root.file_name().is_none_or(|name| name != "files")
        || !root
            .components()
            .all(|c| !matches!(c, std::path::Component::ParentDir))
    {
        return Err(Failure::Storage);
    }
    let directory = root.join(name);
    match create_private_dir(&directory) {
        Ok(()) => {
            sync_dir(root)?;
        }
        Err(e)
            if e.kind() == ErrorKind::AlreadyExists && directory.symlink_metadata()?.is_dir() => {}
        Err(e) => return Err(e.into()),
    }
    let lock = private_file()
        .create(true)
        .truncate(false)
        .open(directory.join("store.lock"))?;
    Ok((directory, lock))
}

fn lock_profiles(root: &Path) -> Result<(std::path::PathBuf, File), Failure> {
    let (directory, lock) = open_directory(root, "profiles")?;
    lock.lock()?;
    Ok((directory, lock))
}

pub(crate) fn inventory(
    root: &Path,
    operation: &str,
    expected: u32,
    input: &[u8],
) -> Result<String, Failure> {
    let (directory, _lock) = lock_profiles(root)?;
    vault::inventory(&directory, operation, expected, input)
}

pub(crate) fn transact(
    root: &Path,
    operation: &str,
    expected: u32,
    input: &[u8],
) -> Result<Summary, Failure> {
    let (directory, _lock) = lock_profiles(root)?;
    vault::transact(&directory, operation, expected, input)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
