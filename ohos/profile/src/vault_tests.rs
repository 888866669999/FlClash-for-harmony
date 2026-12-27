use super::super::{
    HEADER as INNER, MAX_BYTES,
    tests::{A, B, Sandbox, rename},
};
use super::*;
use asset::platform::{Fault, with};
use std::fs;

fn anchor(s: &Sandbox) -> Anchor {
    Anchor(asset::read(&s.dir()).unwrap().unwrap())
}

#[test]
fn even_authenticated_payloads_must_match_revision_header_and_both_documents() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("import", 1, B);
    let key = anchor(&s);
    let path = key.slot(&s.dir()).unwrap();
    let saved = key.document(&path).unwrap().encode();
    for (offset, value) in [
        (0, 0),
        (4, 0),
        (4, 1),
        (4, 3),
        (8, 0),
        (8, MAX_BYTES as u32 + 1),
        (12, MAX_BYTES as u32 + 1),
        (12, 1),
        (INNER, 0),
        (INNER + B.len(), 0),
    ] {
        let mut payload = saved.clone();
        payload[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        let payload = key.seal(payload).unwrap();
        fs::write(&path, &payload).unwrap();
        assert_eq!(s.call("read", 0, &[]), "corrupt");
        assert_eq!(s.call("delete", 2, &[]), "corrupt");
        assert_eq!(fs::read(&path).unwrap(), payload);
    }
}

#[test]
fn only_ciphertext_lands_on_disk_and_each_revision_retires_its_key() {
    let s = Sandbox::new();
    assert_eq!(s.call("read", 0, &[]), "0:0:0:0:0");
    assert!(asset::read(&s.dir()).unwrap().is_none());
    s.call("import", 0, A);
    let first = anchor(&s);
    let old_path = first.slot(&s.dir()).unwrap();
    let first_file = fs::read(&old_path).unwrap();
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    let second = anchor(&s);
    assert!(first.0[HEADER..] != second.0[HEADER..]);
    assert!(!old_path.exists());
    let path = second.slot(&s.dir()).unwrap();
    let bytes = fs::read(&path).unwrap();
    assert_eq!(bytes.len(), NONCE + INNER + A.len() + B.len() + TAG);
    for text in [
        b"proxies:".as_slice(),
        A,
        B,
        &first.0[HEADER..],
        &second.0[HEADER..],
    ] {
        assert!(!bytes.windows(text.len()).any(|chunk| chunk == text));
    }
    let draft = second.document(&path).unwrap();
    assert_eq!(draft.current.as_slice(), B);
    assert_eq!(draft.previous.as_slice(), A);
    assert_eq!(s.call("restore", 2, &[]), "3:2:1:2:0");
    assert!(!path.exists());
    fs::write(&old_path, &first_file).unwrap();
    assert_eq!(s.call("read", 0, &[]), "corrupt");
    assert_eq!(s.call("import", 3, B), "corrupt");
    assert_eq!(fs::read(old_path).unwrap(), first_file);
}

#[test]
fn delete_retires_both_versions_even_if_old_slots_return() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let first = fs::read(s.dir().join(SLOTS[1])).unwrap();
    s.call("import", 1, B);
    let second = fs::read(s.dir().join(SLOTS[0])).unwrap();
    assert_eq!(s.call("delete", 2, &[]), "3:0:0:0:0");
    let deleted = anchor(&s);
    assert!(deleted.0.starts_with(EMPTY));
    assert!(deleted.0[HEADER..].iter().all(|&b| b == 0));
    for (name, bytes) in [(SLOTS[1], &first), (SLOTS[0], &second), (TEMP, &second)] {
        fs::write(s.dir().join(name), bytes).unwrap();
    }
    assert_eq!(s.call("read", 0, &[]), "3:0:0:0:0");
    assert_eq!(s.call("restore", 3, &[]), "stale");
    assert_eq!(s.call("import", 2, B), "stale");
    for name in [SLOTS[1], SLOTS[0], TEMP] {
        assert!(!s.dir().join(name).exists());
    }
}

#[test]
fn locked_service_never_falls_back_or_modifies_either_slot() {
    let s = Sandbox::new();
    with(&s.dir(), |a| a.fault = Fault::Locked);
    assert_eq!(s.call("read", 0, &[]), "vault");
    assert_eq!(s.call("import", 0, A), "vault");
    with(&s.dir(), |a| a.fault = Fault::None);
    s.call("import", 0, A);
    let file = s.dir().join(SLOTS[1]);
    let bytes = fs::read(&file).unwrap();
    let other = s.dir().join(SLOTS[0]);
    fs::write(&other, b"orphan").unwrap();
    with(&s.dir(), |a| a.fault = Fault::Locked);
    assert!(matches!(current(&s.dir(), 1), Err(Failure::Vault)));
    for op in ["read", "restore", "preview", "delete", "import"] {
        assert_eq!(s.call(op, 1, if op == "import" { B } else { &[] }), "vault");
    }
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(fs::read(&other).unwrap(), b"orphan");
    with(&s.dir(), |a| a.fault = Fault::None);
    assert_eq!(s.call("read", 0, &[]), "1:2:1:2:0");
    assert!(!other.exists());
}

#[test]
fn failed_first_commit_does_not_promote_staged_bytes() {
    let s = Sandbox::new();
    with(&s.dir(), |a| a.fault = Fault::BeforeUpdate);
    assert_eq!(s.call("import", 0, A), "vault");
    let staged = s.dir().join(SLOTS[1]);
    let file = fs::read(&staged).unwrap();
    assert!(!file.windows(A.len()).any(|w| w == A));
    assert_eq!(anchor(&s).revision(), 0);
    with(&s.dir(), |a| a.fault = Fault::None);
    assert_eq!(s.call("read", 0, &[]), "0:0:0:0:0");
    assert!(!staged.exists());
    assert_eq!(s.call("import", 0, B), "1:1:0:0:0");
    fs::write(&staged, file).unwrap();
    assert_eq!(s.call("read", 0, &[]), "corrupt");
}

#[test]
fn uncertain_update_or_deletion_reopens_only_the_committed_revision() {
    for op in ["import", "delete"] {
        for fault in [Fault::BeforeUpdate, Fault::LostReply, Fault::LostReadback] {
            let s = Sandbox::new();
            s.call("import", 0, A);
            let committed = fault != Fault::BeforeUpdate;
            with(&s.dir(), |a| a.fault = fault);
            assert_eq!(s.call(op, 1, if op == "import" { B } else { &[] }), "vault");
            let before = s.dir().join(SLOTS[1]);
            let after = s.dir().join(SLOTS[0]);
            assert!(before.exists());
            assert_eq!(after.exists(), op == "import");
            with(&s.dir(), |a| a.fault = Fault::None);
            let expected = match (committed, op) {
                (false, _) => "1:2:1:2:0",
                (true, "delete") => "2:0:0:0:0",
                _ => "2:1:0:0:1",
            };
            assert_eq!(s.call("read", 0, &[]), expected);
            assert_eq!(before.exists(), !committed);
            assert_eq!(after.exists(), committed && op == "import");
        }
    }
}

#[test]
fn ambiguous_or_missing_state_does_not_overwrite_surviving_evidence() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let file = s.dir().join(SLOTS[1]);
    let bytes = fs::read(&file).unwrap();
    let key = anchor(&s);
    with(&s.dir(), |a| a.record = None);
    assert_eq!(s.call("read", 0, &[]), "corrupt");
    assert_eq!(s.call("import", 0, B), "corrupt");
    assert_eq!(fs::read(&file).unwrap(), bytes);
    for offset in [0, 4, HEADER] {
        let mut damaged = key.0.clone();
        damaged[offset] ^= 1;
        with(&s.dir(), |a| a.record = Some(damaged));
        assert_eq!(s.call("delete", 1, &[]), "corrupt");
        assert_eq!(fs::read(&file).unwrap(), bytes);
    }
    with(&s.dir(), |a| a.record = Some(key.0));
    fs::rename(&file, s.dir().join(SLOTS[0])).unwrap();
    assert_eq!(s.call("read", 0, &[]), "corrupt");
    assert_eq!(fs::read(s.dir().join(SLOTS[0])).unwrap(), bytes);
}

#[test]
fn failed_cleanup_requires_retry_without_reversing_a_delete() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    with(&s.dir(), |a| a.fault = Fault::LostReply);
    assert_eq!(s.call("delete", 1, &[]), "vault");
    let blocked = s.dir().join(SLOTS[0]);
    fs::create_dir(&blocked).unwrap();
    assert_eq!(s.call("import", 2, B), "storage");
    fs::remove_dir(&blocked).unwrap();
    assert_eq!(s.call("read", 0, &[]), "2:0:0:0:0");
    assert!(!s.dir().join(SLOTS[1]).exists());
}

#[test]
fn development_plaintext_is_never_opened_replaced_or_silently_removed() {
    for name in ["draft", "draft.tmp"] {
        let s = Sandbox::new();
        fs::create_dir(s.dir()).unwrap();
        let file = s.dir().join(name);
        fs::write(&file, A).unwrap();
        assert_eq!(s.call("read", 0, &[]), "legacy");
        assert_eq!(s.call("import", 0, B), "legacy");
        assert_eq!(s.call("delete", 0, &[]), "legacy");
        assert_eq!(fs::read(file).unwrap(), A);
        assert!(asset::read(&s.dir()).unwrap().is_none());
    }
}

#[test]
fn both_documents_fit_at_the_input_limit() {
    let s = Sandbox::new();
    let [a, b] = [A, B].map(|yaml| {
        let mut bytes = yaml.to_vec();
        bytes.push(b'#');
        bytes.resize(MAX_BYTES, b' ');
        bytes
    });
    assert_eq!(s.call("import", 0, &a), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, &b), "2:1:0:0:1");
    let path = anchor(&s).slot(&s.dir()).unwrap();
    assert_eq!(path.metadata().unwrap().len(), MAX_FILE as u64);
    assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
    assert_eq!(s.call("restore", 2, &[]), "3:2:1:2:0");
    assert_eq!(s.call("delete", 3, &[]), "4:0:0:0:0");
}

#[test]
fn revision_exhaustion_cannot_wrap_a_tombstone_to_zero() {
    let s = Sandbox::new();
    let last = Anchor::empty(u32::MAX);
    with(&s.dir(), |a| a.record = Some(last.0.clone()));
    assert_eq!(s.call("import", u32::MAX, A), "storage");
    assert_eq!(s.call("delete", u32::MAX, &[]), "storage");
    assert_eq!(s.call("read", 0, &[]), "4294967295:0:0:0:0");
    assert_eq!(s.call("import", 0, B), "stale");
    assert!(anchor(&s).0 == last.0);
    for name in [TEMP, SLOTS[0], SLOTS[1]] {
        assert!(!s.dir().join(name).exists());
    }
}

fn blocks(s: &Sandbox) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
    fs::read_dir(s.dir().join(catalog::DIRECTORY))
        .unwrap()
        .map(|item| {
            let path = item.unwrap().path();
            let bytes = fs::read(&path).unwrap();
            (path, bytes)
        })
        .collect()
}

#[test]
fn adding_the_second_profile_migrates_both_versions_only_on_commit() {
    for fault in [Fault::BeforeUpdate, Fault::LostReply, Fault::LostReadback] {
        let s = Sandbox::new();
        s.call("import", 0, A);
        s.call("import", 1, B);
        let original = anchor(&s);
        let path = original.slot(&s.dir()).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(s.call("add", 2, b"secret: ["), "syntax");
        assert!(!s.dir().join(catalog::DIRECTORY).exists());
        let committed = fault != Fault::BeforeUpdate;
        with(&s.dir(), |a| a.fault = fault);
        assert_eq!(s.call("add", 2, A), "vault");
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let staged = blocks(&s);
        assert_eq!(staged.len(), 2);
        with(&s.dir(), |a| a.fault = Fault::None);
        if committed {
            assert_eq!(s.call("read", 0, &[]), "3:1:0:0:1:1:1,3");
            assert_eq!(blocks(&s), staged);
            assert!(!path.exists());
            assert_eq!(s.call("restore", 3, &[]), "4:2:1:2:0:1:1,3");
        } else {
            assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
            assert!(blocks(&s).is_empty());
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert_eq!(s.call("add", 2, A), "3:1:0:0:1:1:1,3");
        }
    }
}

#[test]
fn switching_only_reseals_the_index_and_updates_retire_only_one_block() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("add", 1, B);
    let before = blocks(&s);
    let initial = anchor(&s);
    assert!(initial.0.starts_with(LIBRARY));
    let slot = initial.slot(&s.dir()).unwrap();
    let index = fs::read(&slot).unwrap();
    for bytes in before.values().chain([&index]) {
        for text in [b"proxies:".as_slice(), &initial.0[HEADER..]] {
            assert!(!bytes.windows(text.len()).any(|chunk| chunk == text));
        }
    }
    assert_eq!(s.call("select", 2, &2u32.to_le_bytes()), "3:1:0:0:0:2:1,2");
    assert_eq!(blocks(&s), before);
    assert!(!slot.exists());
    assert!(initial.0[HEADER..] != anchor(&s).0[HEADER..]);
    assert_eq!(s.call("import", 3, A), "4:2:1:2:1:2:1,2");
    let after = blocks(&s);
    assert_eq!(after.len(), 2);
    assert_eq!(
        before
            .iter()
            .filter(|(k, v)| after.get(*k) == Some(*v))
            .count(),
        1
    );
    assert_eq!(s.call("delete", 4, &[]), "5:2:1:2:0:1:1");
    assert_eq!(blocks(&s).len(), 1);
    assert_eq!(s.call("delete", 5, &[]), "6:0:0:0:0");
    assert!(blocks(&s).is_empty());
    for (path, bytes) in before {
        fs::write(path, bytes).unwrap();
    }
    fs::write(slot, index).unwrap();
    assert_eq!(s.call("read", 0, &[]), "6:0:0:0:0");
    assert!(blocks(&s).is_empty());
}

#[test]
fn recovery_of_each_collection_operation_follows_only_the_asset() {
    for (op, input, reply, count) in [
        ("add", B, "3:2:1:2:0:1:1,2,3", 3),
        ("import", B, "3:1:0:0:1:1:1,2", 2),
        ("select", &2u32.to_le_bytes(), "3:1:0:0:0:2:1,2", 2),
        ("delete", &[], "3:1:0:0:0:2:2", 1),
    ] {
        for fault in [Fault::BeforeUpdate, Fault::LostReply, Fault::LostReadback] {
            let s = Sandbox::new();
            s.call("import", 0, A);
            let previous = s.call("add", 1, B);
            let original = blocks(&s);
            let committed = fault != Fault::BeforeUpdate;
            with(&s.dir(), |a| a.fault = fault);
            assert_eq!(s.call(op, 2, input), "vault");
            with(&s.dir(), |a| a.fault = Fault::Locked);
            let pending = blocks(&s);
            assert_eq!(s.call("read", 0, &[]), "vault");
            assert_eq!(blocks(&s), pending);
            with(&s.dir(), |a| a.fault = Fault::None);
            if committed {
                assert_eq!(s.call("read", 0, &[]), reply);
                assert_eq!(blocks(&s).len(), count);
                assert_eq!(s.call(op, 2, input), "stale");
            } else {
                assert_eq!(s.call("read", 0, &[]), previous);
                assert_eq!(blocks(&s), original);
            }
        }
    }
}

#[test]
fn unreadable_selection_is_not_published_and_missing_records_never_trigger_cleanup() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let original = s.call("add", 1, B);
    let key = anchor(&s);
    let slot = key.slot(&s.dir()).unwrap();
    let index = fs::read(&slot).unwrap();
    let files = blocks(&s);
    let (path, bytes) = files.iter().min_by_key(|(_, b)| b.len()).unwrap();
    let mut damaged = bytes.clone();
    damaged[NONCE] ^= 1;
    fs::write(path, &damaged).unwrap();
    assert_eq!(s.call("select", 2, &2u32.to_le_bytes()), "corrupt");
    assert_eq!(s.call("delete", 2, &[]), "corrupt");
    assert_eq!(s.call("read", 0, &[]), original);
    assert_eq!(fs::read(&slot).unwrap(), index);
    fs::remove_file(path).unwrap();
    assert_eq!(s.call("add", 2, B), "corrupt");
    fs::write(path, bytes).unwrap();
    fs::remove_file(&slot).unwrap();
    with(&s.dir(), |a| a.record = None);
    assert_eq!(s.call("import", 0, B), "corrupt");
    assert_eq!(blocks(&s), files);
    with(&s.dir(), |a| a.record = Some(key.0));
    fs::write(slot, index).unwrap();
    assert_eq!(s.call("select", 2, &2u32.to_le_bytes()), "3:1:0:0:0:2:1,2");
}

#[test]
fn cleanup_only_reclaims_owned_version_files() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let summary = s.call("add", 1, B);
    let directory = s.dir().join(catalog::DIRECTORY);
    let orphan = directory.join("00000000000000000000000000000000.seal");
    let unknown = directory.join("00000000000000000000000000000000");
    fs::write(&unknown, b"keep").unwrap();
    fs::write(&orphan, b"incomplete").unwrap();
    assert_eq!(s.call("read", 0, &[]), summary);
    assert!(unknown.exists() && !orphan.exists());
    fs::create_dir(&orphan).unwrap();
    assert_eq!(s.call("delete", 2, &[]), "corrupt");
    assert!(orphan.is_dir());
    fs::remove_dir(&orphan).unwrap();
    assert_eq!(s.call("read", 0, &[]), summary);
}

#[cfg(unix)]
#[test]
fn collection_directory_links_are_never_followed() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let dir = s.dir();
    let output = dir.join("not-the-library");
    fs::create_dir(&output).unwrap();
    let foreign = output.join("00000000000000000000000000000000.seal");
    fs::write(&foreign, A).unwrap();
    std::os::unix::fs::symlink(&output, dir.join(catalog::DIRECTORY)).unwrap();
    assert_eq!(s.call("add", 1, B), "corrupt");
    assert_eq!(fs::read(foreign).unwrap(), A);
}

#[test]
fn authenticated_catalog_requires_a_matching_revision_selection_and_unique_rows() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let original = s.call("add", 1, B);
    let key = anchor(&s);
    let slot = key.slot(&s.dir()).unwrap();
    let index = fs::read(&slot).unwrap();
    let saved = key.unseal(&slot, MAX_FILE).unwrap();
    let files = blocks(&s);
    let first = 12;
    let second = first + 20 + RECORD_SIZE;
    for (offset, value) in [
        (0, 0u32),
        (4, 1),
        (8, 3),
        (first, 0),
        (second, 1),
        (second + 20, 0),
        (second + 24, 3),
    ] {
        let mut data = saved.clone();
        data[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        fs::write(&slot, key.seal(data).unwrap()).unwrap();
        assert_eq!(s.call("delete", 2, &[]), "corrupt");
        assert_eq!(blocks(&s), files);
    }
    let mut duplicate = saved.clone();
    duplicate.copy_within(first + 4..first + 20, second + 4);
    fs::write(&slot, key.seal(duplicate).unwrap()).unwrap();
    assert_eq!(s.call("read", 0, &[]), "corrupt");
    let mut short = saved;
    short.pop();
    fs::write(&slot, key.seal(short).unwrap()).unwrap();
    assert_eq!(s.call("read", 0, &[]), "corrupt");
    fs::write(slot, index).unwrap();
    assert_eq!(s.call("read", 0, &[]), original);
}

#[test]
fn last_revision_can_still_be_read_but_cannot_wrap_on_switch_or_write() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("add", 1, B);
    let mut shelf = Shelf::open(&s.dir(), &anchor(&s)).unwrap();
    shelf.store.revision = u32::MAX;
    shelf.publish(&s.dir()).unwrap();
    let files = blocks(&s);
    for (op, bytes) in [
        ("add", A),
        ("select", &2u32.to_le_bytes()),
        ("delete", &[]),
        ("import", B),
    ] {
        assert_eq!(s.call(op, u32::MAX, bytes), "storage");
        assert_eq!(blocks(&s), files);
    }
    assert_eq!(s.call("import", u32::MAX, A), "4294967295:2:1:2:0:1:1,2");
}

#[test]
fn uncertain_rename_keeps_both_indexes_and_never_rewrites_blocks() {
    for fault in [Fault::BeforeUpdate, Fault::LostReply, Fault::LostReadback] {
        let s = Sandbox::new();
        s.call("import", 0, A);
        let old = s.call("add", 1, B);
        let files = blocks(&s);
        let old_path = anchor(&s).slot(&s.dir()).unwrap();
        let old_bytes = fs::read(&old_path).unwrap();
        let label = "secret display name";
        let uncommitted = fault == Fault::BeforeUpdate;
        with(&s.dir(), |a| a.fault = fault);
        assert_eq!(s.call("rename", 2, &rename(1, label)), "vault");
        assert_eq!(fs::read(&old_path).unwrap(), old_bytes);
        let new_path = s.dir().join(SLOTS[1]);
        let bytes = fs::read(&new_path).unwrap();
        assert!(!bytes.windows(label.len()).any(|w| w == label.as_bytes()));
        with(&s.dir(), |a| a.fault = Fault::None);
        if uncommitted {
            assert_eq!(s.call("read", 0, &[]), old);
            assert!(!new_path.exists());
        } else {
            let named = format!("3:2:1:2:0:1:1,2\n{label}\n");
            assert_eq!(s.call("read", 0, &[]), named);
            assert!(!old_path.exists());
            assert_eq!(s.call("rename", 3, &rename(1, label)), named);
            assert_eq!(fs::read(&new_path).unwrap(), bytes);
        }
        assert_eq!(blocks(&s), files);
    }
}

#[test]
fn even_authenticated_names_require_valid_padding_utf8_and_distinct_labels() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("add", 1, B);
    let good = s.call("rename", 2, &rename(1, "Office"));
    let key = anchor(&s);
    let slot = key.slot(&s.dir()).unwrap();
    let index = fs::read(&slot).unwrap();
    let saved = key.unseal(&slot, MAX_FILE).unwrap();
    let first = 12 + 20 + RECORD_SIZE;
    let second = first + name::BYTES + 20 + RECORD_SIZE;
    assert_eq!(&saved[..4], b"FCI3");
    for (offset, text) in [
        (first, &[0u8; 6][..]),
        (first, b"\xff"),
        (first, b"\n"),
        (first + 7, b"x"),
        (second, b"Office"),
        (second, &[b'x'; 65]),
    ] {
        let mut data = saved.clone();
        data[offset..offset + text.len()].copy_from_slice(text);
        fs::write(&slot, key.seal(data).unwrap()).unwrap();
        assert_eq!(s.call("read", 0, &[]), "corrupt");
        assert_eq!(s.call("rename", 3, &rename(1, "New")), "corrupt");
    }
    fs::write(slot, index).unwrap();
    assert_eq!(s.call("read", 0, &[]), good);
}
