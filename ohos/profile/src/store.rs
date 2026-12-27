use crate::candidate::{self, Reason};
use crate::inspect::{Counts, MAX_BYTES, Problem, checked, inspect};
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

#[cfg(any(test, feature = "apply-lab"))]
#[path = "handoff.rs"]
pub(crate) mod handoff;

const MAGIC: &[u8; 4] = b"FCP1";
const HEADER: usize = 16;
const HASH: usize = 32;
const MAX_FILE: usize = HEADER + 2 * MAX_BYTES + HASH;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Invalid(Problem),
    Candidate(Reason),
    Stale,
    Corrupt,
    Storage,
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
}

#[derive(Default)]
struct Store {
    revision: u32,
    current: Vec<u8>,
    previous: Vec<u8>,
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

impl Store {
    fn read(path: &Path) -> Result<Self, Failure> {
        let file = match File::open(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            result => result?,
        };
        if !file.metadata()?.is_file() {
            return Err(Failure::Corrupt);
        }
        let mut data = Vec::new();
        file.take(MAX_FILE as u64 + 1).read_to_end(&mut data)?;
        if !(HEADER + HASH..=MAX_FILE).contains(&data.len()) || !data.starts_with(MAGIC) {
            return Err(Failure::Corrupt);
        }
        let (payload, checksum) = data.split_at(data.len() - HASH);
        if Sha256::digest(payload).as_slice() != checksum {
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
            current: current.to_vec(),
            previous: previous.to_vec(),
        })
    }

    fn write(&self, directory: &Path, path: &Path, temp: &Path) -> io::Result<()> {
        let mut data = Vec::with_capacity(HEADER + self.current.len() + self.previous.len());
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
        replace_checked(directory, path, temp, &data)
    }

    fn load(directory: &Path) -> Result<Self, Failure> {
        discard_temp(&directory.join("draft.tmp"))?;
        Self::read(&directory.join("draft"))
    }

    fn commit(
        mut self,
        directory: &Path,
        operation: &str,
        expected: u32,
        input: &[u8],
    ) -> Result<Summary, Failure> {
        let revision = self.revision;
        let summary = self.update(operation, expected, input)?;
        let temp = directory.join("draft.tmp");
        if summary.revision != revision
            && let Err(e) = self.write(directory, &directory.join("draft"), &temp)
        {
            let _ = discard_temp(&temp);
            return Err(e.into());
        }
        Ok(summary)
    }

    fn update(&mut self, operation: &str, expected: u32, input: &[u8]) -> Result<Summary, Failure> {
        if operation != "read" && self.revision != expected {
            return Err(Failure::Stale);
        }
        if operation != "import" && !input.is_empty() {
            return Err(Failure::Storage);
        }
        let (text, mut counts) = if self.current.is_empty() {
            ("", Counts::default())
        } else {
            checked(&self.current).map_err(|_| Failure::Corrupt)?
        };
        let previous = if self.previous.is_empty() {
            None
        } else {
            Some(inspect(&self.previous).map_err(|_| Failure::Corrupt)?)
        };
        let changed = match operation {
            "read" => false,
            "preview" => {
                if self.current.is_empty() {
                    return Err(Failure::Stale);
                }
                candidate::derive(text, &counts).map_err(Failure::Candidate)?;
                false
            }
            "import" if input == self.current && !input.is_empty() => false,
            "import" => {
                counts = inspect(input).map_err(Failure::Invalid)?;
                self.previous = std::mem::replace(&mut self.current, input.to_vec());
                true
            }
            "restore" => {
                counts = previous.ok_or(Failure::Stale)?;
                self.current = std::mem::take(&mut self.previous);
                true
            }
            "delete" => {
                counts = Counts::default();
                self.current.clear();
                self.previous.clear();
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

pub(crate) fn replace_checked(
    directory: &Path,
    path: &Path,
    temp: &Path,
    data: &[u8],
) -> io::Result<()> {
    let mut file = private_file().create_new(true).open(temp)?;
    file.write_all(data)?;
    file.write_all(&Sha256::digest(data))?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, path)?;
    sync_dir(directory)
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
    let builder = &mut DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    match builder.create(&directory) {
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

pub(crate) fn transact(
    root: &Path,
    operation: &str,
    expected: u32,
    input: &[u8],
) -> Result<Summary, Failure> {
    let (directory, lock) = open_directory(root, "profiles")?;
    lock.lock()?;
    Store::load(&directory)?.commit(&directory, operation, expected, input)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
