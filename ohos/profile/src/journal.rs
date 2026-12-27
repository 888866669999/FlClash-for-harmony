use crate::store::handoff::{self, Handoff, SOURCE};
use crate::store::{
    Failure, discard_temp, open_directory, private_file, replace_checked, sync_dir,
};
use crate::{candidate, inspect};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

#[path = "runtime.rs"]
mod runtime;
use runtime::RuntimeHome;

fn derive(input: &[u8]) -> Result<String, Failure> {
    let (text, counts) = inspect::checked(input).map_err(Failure::Invalid)?;
    candidate::derive(text, &counts).map_err(Failure::Candidate)
}

fn read_exact_file(path: &Path, size: usize) -> Result<Option<Vec<u8>>, Failure> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(meta) if !meta.is_file() || meta.len() != size as u64 => return Err(Failure::Corrupt),
        _ => {}
    }
    let mut bytes = vec![0; size];
    File::open(path)?.read_exact(&mut bytes)?;
    Ok(Some(bytes))
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Record {
    good: u8,
    pending: u8,
}

impl Record {
    fn read(directory: &Path) -> Result<Self, Failure> {
        let Some(data) = read_exact_file(&directory.join("journal"), 38)? else {
            return Ok(Self::default());
        };
        if &data[..4] != b"FCJ1"
            || data[6..] != Sha256::digest(&data[..6])[..]
            || data[4] > 2
            || data[5] > 2
            || (data[4] != 0 && data[4] == data[5])
        {
            return Err(Failure::Corrupt);
        }
        Ok(Self {
            good: data[4],
            pending: data[5],
        })
    }

    fn write(self, directory: &Path) -> Result<(), Failure> {
        let temp = directory.join("journal.tmp");
        discard_temp(&temp)?;
        let bytes = [b'F', b'C', b'J', b'1', self.good, self.pending];
        Ok(replace_checked(
            directory,
            &directory.join("journal"),
            &temp,
            &bytes,
        )?)
    }
}

struct Trial {
    handoff: Handoff,
    directory: PathBuf,
    _lock: File,
    record: Record,
    selected: Option<u8>,
    verified: bool,
}

impl Trial {
    fn open(root: &Path, owner: Uuid, expected: u32) -> Result<Self, Failure> {
        let handoff = Handoff::acquire(root, owner, expected)?;
        let (directory, lock) = open_directory(root, "profile-trial")?;
        lock.try_lock().map_err(|_| Failure::Storage)?;
        let record = Record::read(&directory)?;
        Ok(Self {
            handoff,
            directory,
            _lock: lock,
            record,
            selected: None,
            verified: false,
        })
    }

    fn sample(&self, revision: u8, create: bool) -> Result<String, Failure> {
        let yaml = match revision {
            1 => derive(SOURCE.as_bytes())?,
            2 => derive(&self.handoff.read()?)?,
            _ => return Err(Failure::Stale),
        };
        let path = self.directory.join(format!("sample-{revision}.yaml"));
        match read_exact_file(&path, yaml.len())? {
            Some(bytes) if bytes == yaml.as_bytes() => {}
            None if create => {
                let temp = self.directory.join("sample.tmp");
                discard_temp(&temp)?;
                let mut file = private_file().create_new(true).open(&temp)?;
                file.write_all(yaml.as_bytes())?;
                file.sync_all()?;
                drop(file);
                fs::rename(temp, path)?;
                sync_dir(&self.directory)?;
            }
            _ => return Err(Failure::Corrupt),
        }
        // Mirror Concord's host_text: raw defaults also inject controller keys.
        let mut raw = concord_config::parse_raw_str(&yaml).map_err(|_| Failure::Corrupt)?;
        for key in [
            "external-controller",
            "secret",
            "external-controller-cors",
            "external-ui",
            "external-ui-name",
        ] {
            raw.general_mut().remove(key);
        }
        let mut digest = String::with_capacity(64);
        for byte in Sha256::digest(concord_config::raw_to_yaml(&raw)) {
            write!(digest, "{byte:02x}").map_err(|_| Failure::Storage)?;
        }
        Ok(digest)
    }

    fn advance(&mut self, op: &str, revision: u8, digest: Option<&str>) -> Result<String, Failure> {
        let record = self.record;
        if !(1..=2).contains(&revision) || Record::read(&self.directory)? != record {
            return Err(Failure::Stale);
        }
        match (op, digest) {
            ("stage", None)
                if self.selected.is_none()
                    && record.good != revision
                    && ((record.good == 0
                        && (record.pending == 0 || record.pending == revision))
                        || (self.verified && record.pending == 0)) =>
            {
                let hash = self.sample(revision, record.pending == 0)?;
                let next = Record {
                    pending: revision,
                    ..record
                };
                next.write(&self.directory)?;
                self.record = next;
                self.selected = Some(revision);
                Ok(hash)
            }
            ("restore", None) if revision == record.good => {
                let hash = self.sample(revision, false)?;
                self.selected = Some(revision);
                Ok(hash)
            }
            ("confirm", Some(hash)) if self.selected == Some(revision) => {
                if self.sample(revision, false)? != hash {
                    return Err(Failure::Corrupt);
                }
                let next = Record {
                    good: revision,
                    pending: 0,
                };
                next.write(&self.directory)?;
                self.record = next;
                self.selected = None;
                self.verified = true;
                Ok("ok".into())
            }
            _ => Err(Failure::Stale),
        }
    }
}

struct Engine {
    active: Option<Trial>,
    runtime: Option<RuntimeHome>,
}

static ENGINE: Mutex<Engine> = Mutex::new(Engine {
    active: None,
    runtime: None,
});

pub(crate) fn request(
    root: &Path,
    op: &str,
    revision: u32,
    bytes: &[u8],
) -> Result<String, Failure> {
    let input = std::str::from_utf8(bytes).map_err(|_| Failure::Stale)?;
    let (id, digest) = match input.split_once(':') {
        Some((id, hash)) => (id, Some(hash)),
        None => (input, None),
    };
    let owner = Uuid::try_parse(id).map_err(|_| Failure::Stale)?;
    if id.len() != 36 || owner.is_nil() {
        return Err(Failure::Stale);
    }
    if op == "prepare" && revision == 0 && digest.is_none() {
        return handoff::prepare(root, owner).map(|r| r.to_string());
    }
    if op == "verify" && digest.is_none() {
        let trial = Trial::open(root, owner, revision)?;
        if trial.record.good != 1 || trial.record.pending != 0 {
            return Err(Failure::Stale);
        }
        trial.sample(1, false)?;
        return Ok("ok".into());
    }
    let mut engine = ENGINE.lock().map_err(|_| Failure::Storage)?;
    if op == "open" && digest.is_none() && engine.active.is_none() {
        let trial = Trial::open(root, owner, revision)?;
        let baseline = match (trial.record.good, trial.record.pending) {
            (0, 0 | 1) => "stage",
            (1, 0) => "restore",
            (1, 2) => "recover",
            _ => return Err(Failure::Corrupt),
        };
        match &engine.runtime {
            Some(runtime) => runtime.check(root)?,
            None => engine.runtime = Some(RuntimeHome::acquire(root)?),
        }
        engine.active = Some(trial);
        return Ok(baseline.into());
    }
    let trial = engine.active.as_mut().ok_or(Failure::Stale)?;
    if trial.handoff.owner != owner || trial.directory.parent() != Some(root) {
        return Err(Failure::Stale);
    }
    if op == "close" && revision == 0 && digest.is_none() {
        engine.active = None;
        return Ok("ok".into());
    }
    trial.advance(op, revision.try_into().map_err(|_| Failure::Stale)?, digest)
}

#[cfg(test)]
#[path = "journal_tests.rs"]
mod tests;
