use super::super::{Selection, create_private_dir, private_file};
use super::{
    Anchor, Failure, MAX_FILE, NONCE, RECORD_SIZE, Record, Store, TAG, name, present, sync_dir,
};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use zeroize::Zeroizing;

pub(super) const DIRECTORY: &str = "versions";
const INDEX: &[u8; 4] = b"FCI2";
const NAMED: &[u8; 4] = b"FCI3";
const BLOCK: &[u8; 4] = b"FCB2";
const LIMIT: usize = 32;
const PREFIX: usize = 12;
const ENTRY: usize = 4 + 16 + RECORD_SIZE;
const NAMED_ENTRY: usize = ENTRY + name::BYTES;
const MAX_INDEX: usize = NONCE + PREFIX + LIMIT * NAMED_ENTRY + TAG;

struct Entry {
    id: u32,
    file: Uuid,
    key: Anchor,
    name: Zeroizing<String>,
}

fn path(dir: &Path, file: Uuid) -> PathBuf {
    dir.join(DIRECTORY).join(format!("{}.seal", file.simple()))
}

fn check_directory(dir: &Path) -> Result<(), Failure> {
    let directory = dir.join(DIRECTORY);
    if !present(&directory)? || !directory.symlink_metadata()?.is_dir() {
        return Err(Failure::Corrupt);
    }
    Ok(())
}

impl Entry {
    fn write(dir: &Path, id: u32, store: &Store) -> Result<Self, Failure> {
        let key = Anchor::keyed(BLOCK, store.revision)?;
        let mut name = [0; 16];
        getrandom::fill(&mut name).map_err(|_| Failure::Vault)?;
        let file = Uuid::from_bytes(name);
        let bytes = key.seal(store.encode())?;
        let mut out = private_file().create_new(true).open(path(dir, file))?;
        out.write_all(&bytes)?;
        out.sync_all()?;
        drop(out);
        sync_dir(&dir.join(DIRECTORY))?;
        Ok(Self {
            id,
            file,
            key,
            name: Zeroizing::default(),
        })
    }
}

pub(super) struct Catalog {
    entries: Vec<Entry>,
    selected: usize,
}

impl Catalog {
    pub(super) fn migrate(dir: &Path, store: &Store) -> Result<Self, Failure> {
        if !present(&dir.join(DIRECTORY))? {
            create_private_dir(&dir.join(DIRECTORY))?;
            sync_dir(dir)?;
        }
        check_directory(dir)?;
        Ok(Self {
            entries: vec![Entry::write(dir, 1, store)?],
            selected: 0,
        })
    }

    pub(super) fn encode(&self, revision: u32) -> Zeroizing<Vec<u8>> {
        let named = self.entries.iter().any(|entry| !entry.name.is_empty());
        let width = if named { NAMED_ENTRY } else { ENTRY };
        let mut data = Zeroizing::new(Vec::with_capacity(PREFIX + self.entries.len() * width));
        data.extend_from_slice(if named { NAMED } else { INDEX });
        data.extend_from_slice(&revision.to_le_bytes());
        data.extend_from_slice(&self.entries[self.selected].id.to_le_bytes());
        for entry in &self.entries {
            data.extend_from_slice(&entry.id.to_le_bytes());
            data.extend_from_slice(entry.file.as_bytes());
            data.extend_from_slice(&*entry.key.0);
            if named {
                let end = data.len() + name::BYTES;
                data.extend_from_slice(entry.name.as_bytes());
                data.resize(end, 0);
            }
        }
        data
    }

    pub(super) fn open(dir: &Path, anchor: &Anchor, slot: &Path) -> Result<Self, Failure> {
        check_directory(dir)?;
        let data = anchor.unseal(slot, MAX_INDEX)?;
        let revision = anchor.revision();
        let (prefix, rows) = data.split_at_checked(PREFIX).ok_or(Failure::Corrupt)?;
        let width = if prefix.starts_with(INDEX) {
            ENTRY
        } else if prefix.starts_with(NAMED) {
            NAMED_ENTRY
        } else {
            return Err(Failure::Corrupt);
        };
        let rows = rows.chunks_exact(width);
        if !(1..=LIMIT).contains(&rows.len())
            || !rows.remainder().is_empty()
            || prefix[4..8] != revision.to_le_bytes()
        {
            return Err(Failure::Corrupt);
        }
        let mut entries: Vec<Entry> = Vec::with_capacity(rows.len());
        for row in rows {
            let id = u32::from_le_bytes(row[..4].try_into().unwrap());
            let file = Uuid::from_bytes(row[4..20].try_into().unwrap());
            let mut record = Record::new([0; RECORD_SIZE]);
            record.copy_from_slice(&row[20..ENTRY]);
            let name = name::read(&row[ENTRY..])?;
            let key = Anchor(record);
            if id == 0
                || id > key.revision()
                || key.revision() > revision
                || !key.0.starts_with(BLOCK)
                || entries.last().is_some_and(|last| last.id >= id)
                || entries.iter().any(|entry| {
                    entry.file == file
                        || entry.key.revision() == key.revision()
                        || (!name.is_empty() && name == entry.name)
                })
            {
                return Err(Failure::Corrupt);
            }
            let block = path(dir, file);
            if !present(&block)? {
                return Err(Failure::Corrupt);
            }
            let meta = block.symlink_metadata()?;
            if !meta.is_file()
                || meta.len() > MAX_FILE as u64
                || meta.len() <= (NONCE + TAG + super::super::HEADER) as u64
            {
                return Err(Failure::Corrupt);
            }
            entries.push(Entry {
                id,
                file,
                key,
                name,
            });
        }
        if width == NAMED_ENTRY && entries.iter().all(|entry| entry.name.is_empty()) {
            return Err(Failure::Corrupt);
        }
        let selected = entries
            .iter()
            .position(|entry| entry.id.to_le_bytes() == prefix[8..])
            .ok_or(Failure::Corrupt)?;
        Ok(Self { entries, selected })
    }

    pub(super) fn current(&self, dir: &Path, revision: u32) -> Result<Store, Failure> {
        let entry = &self.entries[self.selected];
        let mut store = entry.key.document(&path(dir, entry.file))?;
        store.revision = revision;
        Ok(store)
    }

    pub(super) fn selected_id(&self) -> u32 {
        self.entries[self.selected].id
    }

    pub(super) fn selection(&self) -> Selection {
        Selection {
            selected: self.selected_id(),
            profiles: self
                .entries
                .iter()
                .map(|entry| (entry.id, entry.name.clone()))
                .collect(),
        }
    }

    pub(super) fn rename(&mut self, id: u32, name: Zeroizing<String>) -> Result<bool, Failure> {
        let current = &self.entries[self.selected];
        if current.id != id {
            return Err(Failure::Stale);
        }
        let unique = name::unique(name, |candidate| {
            self.entries
                .iter()
                .any(|entry| entry.id != id && entry.name.as_str() == candidate)
        });
        if current.name == unique {
            return Ok(false);
        }
        self.entries[self.selected].name = unique;
        Ok(true)
    }

    pub(super) fn select(&mut self, id: u32) -> Result<bool, Failure> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.id == id)
            .ok_or(Failure::Stale)?;
        Ok(std::mem::replace(&mut self.selected, index) != index)
    }

    pub(super) fn append(&mut self, dir: &Path, store: &Store) -> Result<(), Failure> {
        if self.entries.len() == LIMIT {
            return Err(Failure::Full);
        }
        self.entries.push(Entry::write(dir, store.revision, store)?);
        Ok(())
    }

    pub(super) fn replace_current(&mut self, dir: &Path, store: &Store) -> Result<(), Failure> {
        let entry = &mut self.entries[self.selected];
        let mut next = Entry::write(dir, entry.id, store)?;
        next.name = std::mem::take(&mut entry.name);
        *entry = next;
        Ok(())
    }

    pub(super) fn remove_current(&mut self) -> bool {
        self.entries.remove(self.selected);
        self.selected = 0;
        !self.entries.is_empty()
    }
}

pub(super) fn cleanup(dir: &Path, catalog: Option<&Catalog>) -> Result<(), Failure> {
    let directory = dir.join(DIRECTORY);
    if !present(&directory)? && catalog.is_none() {
        return Ok(());
    }
    check_directory(dir)?;
    let mut removed = false;
    for file in fs::read_dir(&directory)? {
        let file = file?;
        let name = file.file_name();
        let Some(name) = name.to_str().and_then(|n| n.strip_suffix(".seal")) else {
            continue;
        };
        if name.len() != 32
            || !name
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            continue;
        }
        let id = Uuid::parse_str(name).map_err(|_| Failure::Corrupt)?;
        if catalog.is_some_and(|c| c.entries.iter().any(|e| e.file == id)) {
            continue;
        }
        if !file.file_type()?.is_file() {
            return Err(Failure::Corrupt);
        }
        fs::remove_file(file.path())?;
        removed = true;
    }
    if removed {
        sync_dir(&directory)?;
    }
    Ok(())
}
