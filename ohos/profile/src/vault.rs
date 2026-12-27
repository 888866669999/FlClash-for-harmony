use super::{Failure, MAX_PAYLOAD, Store, Summary, discard_temp, read_bounded, replace, sync_dir};
use chacha20poly1305::{AeadInOut, KeyInit, XChaCha20Poly1305, XNonce};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

#[path = "asset.rs"]
mod asset;

const LIVE: &[u8; 4] = b"FCV1";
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

    fn next(store: &Store) -> Result<Self, Failure> {
        let mut anchor = Self::empty(store.revision);
        if !store.current.is_empty() {
            anchor.0[..4].copy_from_slice(LIVE);
            getrandom::fill(&mut anchor.0[HEADER..]).map_err(|_| Failure::Vault)?;
        }
        Ok(anchor)
    }

    fn revision(&self) -> u32 {
        u32::from_le_bytes(self.0[4..HEADER].try_into().unwrap())
    }

    fn slot(&self, dir: &Path) -> Option<PathBuf> {
        self.0
            .starts_with(LIVE)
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

    fn open(&self, dir: &Path) -> Result<Store, Failure> {
        let Some(path) = self.slot(dir) else {
            if !self.0.starts_with(EMPTY) || self.0[HEADER..].iter().any(|&b| b != 0) {
                return Err(Failure::Corrupt);
            }
            return Ok(Store {
                revision: self.revision(),
                ..Store::default()
            });
        };
        let bytes = read_bounded(&path, MAX_FILE)?.ok_or(Failure::Corrupt)?;
        let (nonce, ciphertext) = bytes.split_at_checked(NONCE).ok_or(Failure::Corrupt)?;
        let mut payload = Zeroizing::new(ciphertext.to_vec());
        let nonce = XNonce::try_from(nonce).map_err(|_| Failure::Corrupt)?;
        self.cipher()
            .decrypt_in_place(&nonce, &self.0[..HEADER], &mut *payload)
            .map_err(|_| Failure::Corrupt)?;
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

fn load(dir: &Path) -> Result<(Store, Option<Anchor>), Failure> {
    if present(&dir.join("draft"))? || present(&dir.join("draft.tmp"))? {
        return Err(Failure::Legacy);
    }
    let anchor = asset::read(dir)?.map(Anchor);
    let store = if let Some(current) = &anchor {
        let store = current.open(dir)?;
        current.cleanup(dir)?;
        store
    } else {
        for name in [TEMP, SLOTS[0], SLOTS[1]] {
            if present(&dir.join(name))? {
                return Err(Failure::Corrupt);
            }
        }
        Store::default()
    };
    Ok((store, anchor))
}

#[cfg(any(unix, test))]
pub(super) fn current(dir: &Path, expected: u32) -> Result<Zeroizing<Vec<u8>>, Failure> {
    let (mut store, _) = load(dir)?;
    if store.revision != expected || store.current.is_empty() {
        return Err(Failure::Stale);
    }
    store.update("read", 0, &[])?;
    Ok(store.current)
}

pub(super) fn transact(
    dir: &Path,
    op: &str,
    expected: u32,
    input: &[u8],
) -> Result<Summary, Failure> {
    let (mut store, anchor) = load(dir)?;
    let revision = store.revision;
    let summary = store.update(op, expected, input)?;
    if summary.revision == revision {
        return Ok(summary);
    }
    if anchor.is_none() {
        Anchor::empty(0).publish(dir, true)?;
    }
    let next = Anchor::next(&store)?;
    if let Some(path) = next.slot(dir) {
        let bytes = next.seal(store.encode())?;
        replace(dir, &path, &dir.join(TEMP), &bytes)?;
    }
    // Only the system record commits a revision. After an ambiguous reply, keep both slots.
    next.publish(dir, false)?;
    next.cleanup(dir)?;
    Ok(summary)
}

#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
