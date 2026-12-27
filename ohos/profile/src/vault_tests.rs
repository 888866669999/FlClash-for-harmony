use super::super::{
    HEADER as INNER, MAX_BYTES,
    tests::{A, B, Sandbox},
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
    let saved = key.open(&s.dir()).unwrap().encode();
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
    let draft = second.open(&s.dir()).unwrap();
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
