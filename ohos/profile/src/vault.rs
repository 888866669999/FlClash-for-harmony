use super::{Failure, MAX_PAYLOAD, Store, Summary, discard_temp, read_bounded, replace, sync_dir};
use chacha20poly1305::{AeadInOut, KeyInit, XChaCha20Poly1305, XNonce};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

#[path = "asset.rs"]
mod asset;

#[path = "name.rs"]
mod name;

#[path = "catalog.rs"]
mod catalog;
use catalog::Catalog;

const LIVE: &[u8; 4] = b"FCV1";
const LIBRARY: &[u8; 4] = b"FCV2";
const EMPTY: &[u8; 4] = b"FCD1";
const HEADER: usize = 8;
const NONCE: usize = 24;
const TAG: usize = 16;
pub(super) const MAX_FILE: usize = NONCE + MAX_PAYLOAD + TAG;
const TEMP: &str = "draft.seal";
const SLOTS: [&str; 2] = ["draft.0", "draft.1"];

const RECORD_SIZE: usize = HEADER + 32;
type Record = Zeroizing<[u8; RECORD_SIZE]>;

struct Anchor(Record);

impl Anchor {
    fn empty(revision: u32) -> Self {
        let mut record = Record::new([0; RECORD_SIZE]);
        record[..4].copy_from_slice(EMPTY);
        record[4..HEADER].copy_from_slice(&revision.to_le_bytes());
        Self(record)
    }

    fn keyed(magic: &[u8; 4], revision: u32) -> Result<Self, Failure> {
        let mut anchor = Self::empty(revision);
        anchor.0[..4].copy_from_slice(magic);
        getrandom::fill(&mut anchor.0[HEADER..]).map_err(|_| Failure::Vault)?;
        Ok(anchor)
    }

    fn revision(&self) -> u32 {
        u32::from_le_bytes(self.0[4..HEADER].try_into().unwrap())
    }

    fn slot(&self, dir: &Path) -> Option<PathBuf> {
        (self.0.starts_with(LIVE) || self.0.starts_with(LIBRARY))
            .then(|| dir.join(SLOTS[self.revision() as usize % 2]))
    }

    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new_from_slice(&self.0[HEADER..]).unwrap()
    }

    fn seal(&self, mut payload: Zeroizing<Vec<u8>>) -> Result<Vec<u8>, Failure> {
        let mut nonce = XNonce::default();
        getrandom::fill(&mut nonce).map_err(|_| Failure::Vault)?;
        let tag = self
            .cipher()
            .encrypt_inout_detached(&nonce, &self.0[..HEADER], payload.as_mut_slice().into())
            .map_err(|_| Failure::Vault)?;
        let mut bytes = Vec::with_capacity(NONCE + payload.len() + TAG);
        bytes.extend_from_slice(&nonce);
        bytes.extend_from_slice(&payload);
        bytes.extend_from_slice(&tag);
        Ok(bytes)
    }

    fn unseal(&self, path: &Path, limit: usize) -> Result<Zeroizing<Vec<u8>>, Failure> {
        let bytes = read_bounded(path, limit)?.ok_or(Failure::Corrupt)?;
        let (nonce, ciphertext) = bytes.split_at_checked(NONCE).ok_or(Failure::Corrupt)?;
        let mut payload = Zeroizing::new(ciphertext.to_vec());
        let nonce = XNonce::try_from(nonce).map_err(|_| Failure::Corrupt)?;
        self.cipher()
            .decrypt_in_place(&nonce, &self.0[..HEADER], &mut *payload)
            .map_err(|_| Failure::Corrupt)?;
        Ok(payload)
    }

    fn document(&self, path: &Path) -> Result<Store, Failure> {
        let payload = self.unseal(path, MAX_FILE)?;
        let store = Store::decode(&payload)?;
        if store.revision != self.revision() || store.current.is_empty() {
            return Err(Failure::Corrupt);
        }
        Ok(store)
    }

    fn cleanup(&self, dir: &Path) -> Result<(), Failure> {
        let active = self.slot(dir);
        let mut removed = false;
        for name in [TEMP, SLOTS[0], SLOTS[1]] {
            let path = dir.join(name);
            if active.as_ref() != Some(&path) && present(&path)? {
                discard_temp(&path)?;
                removed = true;
            }
        }
        if removed {
            sync_dir(dir)?;
        }
        Ok(())
    }

    fn publish(&self, dir: &Path, create: bool) -> Result<(), Failure> {
        asset::write(dir, &self.0, create)?;
        if asset::read(dir)?.as_ref() != Some(&self.0) {
            return Err(Failure::Vault);
        }
        Ok(())
    }
}

fn present(path: &Path) -> Result<bool, Failure> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

struct Shelf {
    store: Store,
    catalog: Option<Catalog>,
}

impl Shelf {
    fn open(dir: &Path, anchor: &Anchor) -> Result<Self, Failure> {
        let revision = anchor.revision();
        let Some(path) = anchor.slot(dir) else {
            if !anchor.0.starts_with(EMPTY) || anchor.0[HEADER..].iter().any(|&b| b != 0) {
                return Err(Failure::Corrupt);
            }
            return Ok(Self {
                store: Store {
                    revision,
                    ..Store::default()
                },
                catalog: None,
            });
        };
        if anchor.0.starts_with(LIVE) {
            return Ok(Self {
                store: anchor.document(&path)?,
                catalog: None,
            });
        }
        let catalog = Catalog::open(dir, anchor, &path)?;
        let store = catalog.current(dir, revision)?;
        Ok(Self {
            store,
            catalog: Some(catalog),
        })
    }

    fn cleanup(&self, dir: &Path, anchor: &Anchor) -> Result<(), Failure> {
        catalog::cleanup(dir, self.catalog.as_ref())?;
        anchor.cleanup(dir)
    }

    fn publish(&self, dir: &Path) -> Result<(), Failure> {
        let revision = self.store.revision;
        let (next, payload) = if let Some(catalog) = &self.catalog {
            (Anchor::keyed(LIBRARY, revision)?, catalog.encode(revision))
        } else if self.store.current.is_empty() {
            (Anchor::empty(revision), Zeroizing::default())
        } else {
            (Anchor::keyed(LIVE, revision)?, self.store.encode())
        };
        if let Some(path) = next.slot(dir) {
            replace(dir, &path, &dir.join(TEMP), &next.seal(payload)?)?;
        }
        // Only the system record commits a revision. After an ambiguous reply, keep both slots.
        next.publish(dir, false)?;
        self.cleanup(dir, &next)
    }

    fn library(&mut self, dir: &Path) -> Result<&mut Catalog, Failure> {
        Ok(match &mut self.catalog {
            Some(catalog) => catalog,
            missing @ None => missing.insert(Catalog::migrate(dir, &self.store)?),
        })
    }

    fn rename(&mut self, dir: &Path, input: &[u8]) -> Result<Summary, Failure> {
        let (id, name) = name::request(input)?;
        if self.store.current.is_empty() || (self.catalog.is_none() && id != 1) {
            return Err(Failure::Stale);
        }
        let mut summary = self.store.update("read", 0, &[])?;
        if self.library(dir)?.rename(id, name)? {
            self.store.revision = self.store.revision.checked_add(1).ok_or(Failure::Storage)?;
            summary.revision = self.store.revision;
        }
        Ok(summary)
    }

    fn add(&mut self, dir: &Path, input: &[u8]) -> Result<Summary, Failure> {
        if self.store.current.is_empty() {
            return Err(Failure::Stale);
        }
        let mut summary = self.store.update("read", 0, &[])?;
        let mut added = Store {
            revision: self.store.revision,
            ..Store::default()
        };
        added.update("import", self.store.revision, input)?;
        self.library(dir)?.append(dir, &added)?;
        self.store.revision = added.revision;
        summary.revision = added.revision;
        Ok(summary)
    }

    fn select(&mut self, dir: &Path, input: &[u8]) -> Result<Summary, Failure> {
        let id = u32::from_le_bytes(input.try_into().map_err(|_| Failure::Storage)?);
        let summary = self.store.update("read", 0, &[])?;
        if self.store.current.is_empty() {
            return Err(Failure::Stale);
        }
        let Some(catalog) = &mut self.catalog else {
            return (id == 1).then_some(summary).ok_or(Failure::Stale);
        };
        if !catalog.select(id)? {
            return Ok(summary);
        }
        let revision = self.store.revision.checked_add(1).ok_or(Failure::Storage)?;
        self.store = catalog.current(dir, revision)?;
        self.store.update("read", 0, &[])
    }

    fn apply(
        &mut self,
        dir: &Path,
        op: &str,
        expected: u32,
        input: &[u8],
    ) -> Result<Summary, Failure> {
        if matches!(op, "add" | "select" | "rename") {
            self.store.expect(expected)?;
            return match op {
                "add" => self.add(dir, input),
                "select" => self.select(dir, input),
                _ => self.rename(dir, input),
            };
        }
        let summary = self.store.update(op, expected, input)?;
        if let Some(catalog) = &mut self.catalog {
            match op {
                "delete" => {
                    if catalog.remove_current() {
                        self.store = catalog.current(dir, summary.revision)?;
                        return self.store.update("read", 0, &[]);
                    }
                    self.catalog = None;
                }
                "import" | "restore" if summary.revision != expected => {
                    catalog.replace_current(dir, &self.store)?
                }
                _ => {}
            }
        }
        Ok(summary)
    }
}

fn load(dir: &Path) -> Result<(Shelf, bool), Failure> {
    if present(&dir.join("draft"))? || present(&dir.join("draft.tmp"))? {
        return Err(Failure::Legacy);
    }
    if let Some(record) = asset::read(dir)? {
        let anchor = Anchor(record);
        let shelf = Shelf::open(dir, &anchor)?;
        shelf.cleanup(dir, &anchor)?;
        Ok((shelf, true))
    } else {
        for name in [TEMP, SLOTS[0], SLOTS[1], catalog::DIRECTORY] {
            if present(&dir.join(name))? {
                return Err(Failure::Corrupt);
            }
        }
        Ok((
            Shelf {
                store: Store::default(),
                catalog: None,
            },
            false,
        ))
    }
}

#[cfg(any(unix, test))]
pub(super) fn current(dir: &Path, expected: u32) -> Result<Zeroizing<Vec<u8>>, Failure> {
    let (mut shelf, _) = load(dir)?;
    if shelf.store.revision != expected || shelf.store.current.is_empty() {
        return Err(Failure::Stale);
    }
    shelf.store.update("read", 0, &[])?;
    Ok(shelf.store.current)
}

pub(super) fn inventory(
    dir: &Path,
    operation: &str,
    expected: u32,
    input: &[u8],
) -> Result<String, Failure> {
    let (shelf, _) = load(dir)?;
    shelf.store.expect(expected)?;
    if shelf.store.current.is_empty() {
        return Err(Failure::Stale);
    }
    let selected = shelf.catalog.as_ref().map_or(1, Catalog::selected_id);
    let (id, mut page) =
        crate::inventory::Page::request(operation, input).ok_or(Failure::Storage)?;
    if id != selected {
        return Err(Failure::Stale);
    }
    crate::inspect::project(&shelf.store.current, Some(&mut page)).map_err(|_| Failure::Corrupt)?;
    shelf.store.previous_counts()?;
    page.response(expected, selected).ok_or(Failure::Storage)
}

pub(super) fn transact(
    dir: &Path,
    op: &str,
    expected: u32,
    input: &[u8],
) -> Result<Summary, Failure> {
    let (mut shelf, exists) = load(dir)?;
    let revision = shelf.store.revision;
    let mut summary = shelf.apply(dir, op, expected, input)?;
    if summary.revision != revision {
        if !exists {
            Anchor::empty(0).publish(dir, true)?;
        }
        shelf.publish(dir)?;
    }
    summary.selection = shelf.catalog.as_ref().map(Catalog::selection);
    Ok(summary)
}

#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
