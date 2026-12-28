use super::*;
use crate::PROFILE_RESPONSE as SPACE;
use std::ffi::CString;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::Barrier;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;

#[path = "collection_tests.rs"]
mod collection;

#[path = "inventory_tests.rs"]
mod inventory_tests;

pub(super) const A: &[u8] = b"proxies: [{name: n1, type: ss}, {name: n2, type: ss}]\nproxy-groups: [{name: g, type: select}]\nrules: [a, b]\n";
pub(super) const B: &[u8] = b"proxies: [{name: other, type: ss}]\n";

pub(super) fn rename(id: u32, label: &str) -> Vec<u8> {
    id.to_le_bytes()
        .into_iter()
        .chain(label.encode_utf16().flat_map(u16::to_le_bytes))
        .collect()
}

pub(super) struct Sandbox(PathBuf);

impl Sandbox {
    pub(super) fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let base =
            std::env::temp_dir().join(format!("flclash-profile-{}-{id}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let files = base.join("files");
        fs::create_dir(&files).unwrap();
        Self(files)
    }

    pub(super) fn dir(&self) -> PathBuf {
        self.0.join("profiles")
    }

    fn draft(&self, rev: u32) -> PathBuf {
        self.dir().join(format!("draft.{}", rev % 2))
    }

    pub(super) fn call(&self, operation: &str, expected: u32, input: &[u8]) -> String {
        crate::response(transact(&self.0, operation, expected, input))
    }

    fn ffi(&self, operation: &str, expected: u32, input: &[u8], capacity: usize) -> String {
        let root = CString::new(self.0.to_str().unwrap()).unwrap();
        let op = CString::new(operation).unwrap();
        let mut output = vec![0xaa; capacity];
        let length = unsafe {
            crate::flclash_profile(
                root.as_ptr(),
                op.as_ptr(),
                expected,
                input.as_ptr(),
                input.len(),
                output.as_mut_ptr(),
                capacity,
            )
        };
        assert!(output[length..].iter().all(|&b| b == 0xaa));
        String::from_utf8(output[..length].to_vec()).unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.0.parent().unwrap());
    }
}

#[test]
fn export_copies_only_the_confirmed_source_and_preserves_the_previous_version() {
    let s = Sandbox::new();
    let path = s.0.join("output.yaml");
    let source = b"\xef\xbb\xbf# original\r\nproxies: [{name: other, type: ss}]\r\n";
    let save = |revision| export::save(&s.0, revision, File::create(&path).unwrap());
    assert_eq!(save(0), Err(Failure::Stale));
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, source), "2:1:0:0:1");
    let sealed = fs::read(s.draft(2)).unwrap();
    assert_eq!(save(1), Err(Failure::Stale));
    assert_eq!(fs::metadata(&path).unwrap().len(), 0);
    for _ in 0..2 {
        assert_eq!(save(2), Ok(true));
        assert_eq!(fs::read(&path).unwrap(), source);
        assert_eq!(fs::read(s.draft(2)).unwrap(), sealed);
        assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
    }
    assert_eq!(s.call("restore", 2, &[]), "3:2:1:2:0");
    assert_eq!(save(3), Ok(true));
    assert_eq!(s.call("delete", 3, &[]), "4:0:0:0:0");
    assert_eq!(fs::read(&path).unwrap(), A);
    for revision in [3, 4] {
        assert_eq!(save(revision), Err(Failure::Stale));
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
    }
}

#[test]
fn export_refuses_nonempty_busy_read_only_and_displaced_files_without_rotating() {
    use std::io::{Seek, SeekFrom};
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("import", 1, B);
    let path = s.0.join("output.yaml");
    let open = || OpenOptions::new().write(true).open(&path).unwrap();
    fs::write(&path, A).unwrap();
    assert_eq!(export::save(&s.0, 2, open()), Ok(false));
    assert_eq!(fs::read(&path).unwrap(), A);
    let lock = File::create(&path).unwrap();
    lock.lock().unwrap();
    assert_eq!(export::save(&s.0, 2, open()), Ok(false));
    drop(lock);
    assert_eq!(export::save(&s.0, 2, File::open(&path).unwrap()), Ok(false));
    let mut file = open();
    file.seek(SeekFrom::Start(1)).unwrap();
    assert_eq!(export::save(&s.0, 2, file), Ok(false));
    assert_eq!(fs::metadata(&path).unwrap().len(), 0);
    assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
    assert_eq!(export::save(&s.0, 2, open()), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), B);
}

#[test]
fn export_rechecks_the_vault_before_writing_and_rejects_the_generic_bridge() {
    let s = Sandbox::new();
    let path = s.0.join("output.yaml");
    s.call("import", 0, A);
    assert_eq!(s.ffi("export", 1, &[], SPACE), "storage");
    let save = || export::save(&s.0, 1, File::create(&path).unwrap());
    fs::write(s.dir().join("draft"), B).unwrap();
    assert_eq!(save(), Err(Failure::Legacy));
    fs::remove_file(s.dir().join("draft")).unwrap();
    fs::write(s.draft(1), B).unwrap();
    assert_eq!(save(), Err(Failure::Corrupt));
    assert_eq!(fs::metadata(&path).unwrap().len(), 0);
}

#[test]
fn export_is_byte_exact_at_the_input_limit() {
    let s = Sandbox::new();
    let path = s.0.join("output.yaml");
    let mut bytes = B.to_vec();
    bytes.push(b'#');
    bytes.resize(MAX_BYTES, b'x');
    assert_eq!(s.call("import", 0, &bytes), "1:1:0:0:0");
    assert_eq!(
        export::save(&s.0, 1, File::create(&path).unwrap()),
        Ok(true)
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

#[cfg(unix)]
#[test]
fn export_ffi_validates_output_space_before_writing_the_transferred_fd() {
    use std::os::fd::IntoRawFd;
    let s = Sandbox::new();
    let path = s.0.join("output.yaml");
    let root = CString::new(s.0.to_str().unwrap()).unwrap();
    s.call("import", 0, B);
    for (capacity, expected) in [(44, ""), (64, "ok:1")] {
        let file = File::create(&path).unwrap();
        let mut buf = vec![0xaa; capacity];
        let n = unsafe {
            export::flclash_profile_export(
                root.as_ptr(),
                1,
                file.into_raw_fd(),
                buf.as_mut_ptr(),
                capacity,
            )
        };
        assert_eq!(&buf[..n], expected.as_bytes());
        assert!(buf[n..].iter().all(|&b| b == 0xaa));
        assert_eq!(fs::read(&path).unwrap(), if n == 0 { &[][..] } else { B });
    }
}

#[test]
fn replacement_retains_one_draft_and_restore_consumes_it() {
    let s = Sandbox::new();
    assert_eq!(s.call("read", 0, &[]), "0:0:0:0:0");
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    let saved = fs::read(s.draft(2)).unwrap();
    assert_eq!(s.call("import", 2, B), "2:1:0:0:1");
    assert_eq!(fs::read(s.draft(2)).unwrap(), saved);
    assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
    assert_eq!(s.call("restore", 2, &[]), "3:2:1:2:0");
    assert_eq!(s.call("restore", 3, &[]), "stale");
    assert_eq!(s.call("read", 0, &[]), "3:2:1:2:0");
    assert_eq!(s.call("import", 3, A), "3:2:1:2:0");
}

#[test]
fn stale_writes_cannot_resurrect_a_deleted_draft() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("import", 1, B);
    for (op, data) in [("import", A), ("restore", &[]), ("delete", &[])] {
        assert_eq!(s.call(op, 1, data), "stale");
    }
    assert_eq!(s.call("delete", 2, &[]), "3:0:0:0:0");
    assert!(!s.draft(1).exists() && !s.draft(2).exists());
    for rev in [0, 1, 2] {
        assert_eq!(s.call("import", rev, B), "stale");
    }
    assert_eq!(s.call("import", 3, A), "4:2:1:2:0");
}

#[test]
fn concurrent_imports_at_one_revision_have_one_winner() {
    let s = Sandbox::new();
    let barrier = Barrier::new(2);
    let mut results = thread::scope(|scope| {
        let handles = [A, B].map(|bytes| {
            scope.spawn(|| {
                barrier.wait();
                s.call("import", 0, bytes)
            })
        });
        handles.map(|handle| handle.join().unwrap())
    });
    results.sort();
    assert_eq!(results[1], "stale");
    assert!(matches!(results[0].as_str(), "1:2:1:2:0" | "1:1:0:0:0"));
    assert_eq!(s.call("read", 0, &[]), results[0]);
}

#[test]
fn orphaned_temp_is_never_promoted() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let temp = s.dir().join("draft.seal");
    for (op, input, reply) in [("read", &[][..], "1:2:1:2:0"), ("import", B, "2:1:0:0:1")] {
        fs::write(&temp, b"interrupted write").unwrap();
        assert_eq!(s.call(op, 1, input), reply);
        assert!(!temp.exists());
    }
}

#[test]
fn corrupt_and_oversize_containers_are_not_overwritten() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let saved = fs::read(s.draft(1)).unwrap();
    let mut tampered = saved.clone();
    tampered[HEADER] ^= 1;
    for data in [
        tampered,
        saved[..HEADER].to_vec(),
        vec![0; vault::MAX_FILE + 1],
    ] {
        fs::write(s.draft(1), &data).unwrap();
        assert_eq!(s.ffi("import", 1, B, SPACE), "corrupt");
        assert_eq!(fs::read(s.draft(1)).unwrap(), data);
    }
}

#[test]
fn invalid_paths_and_operations_fail_closed() {
    let s = Sandbox::new();
    for path in [
        PathBuf::from("files"),
        s.0.join("other"),
        s.0.join("../files"),
    ] {
        assert_eq!(transact(&path, "read", 0, &[]), Err(Failure::Storage));
    }
    fs::write(s.0.join("profiles"), b"not a directory").unwrap();
    assert_eq!(s.call("read", 0, &[]), "storage");
    fs::remove_file(s.0.join("profiles")).unwrap();
    s.call("import", 0, A);
    for op in ["read", "restore", "delete", "unknown"] {
        assert_eq!(s.call(op, 1, B), "storage");
    }
    assert_eq!(s.call("read", 0, &[]), "1:2:1:2:0");
}

#[test]
fn ffi_errors_never_echo_input_or_rotate_versions() {
    let s = Sandbox::new();
    assert_eq!(s.ffi("import", 0, A, SPACE), "1:2:1:2:0");
    assert_eq!(s.ffi("import", 1, B, SPACE), "2:1:0:0:1");
    let saved = fs::read(s.draft(2)).unwrap();
    let deep = format!("secret: {}0{}", "[".repeat(25), "]".repeat(25));
    for (data, code) in [
        (&[][..], "size"),
        (b"secret: [", "syntax"),
        (b"\xffsecret", "encoding"),
        (b"value: !tag secret", "unsupported"),
        (b"secret: 1\nsecret: 2", "duplicate"),
        (deep.as_bytes(), "limit"),
    ] {
        assert_eq!(s.ffi("import", 2, data, SPACE), code);
    }
    assert_eq!(s.ffi("private", 2, &[], SPACE), "storage");
    assert_eq!(s.ffi("import", 0, A, SPACE), "stale");
    assert_eq!(s.call("import", 2, &vec![0; MAX_BYTES + 1]), "size");
    assert_eq!(fs::read(s.draft(2)).unwrap(), saved);
    assert_eq!(s.ffi("restore", 2, &[], SPACE), "3:2:1:2:0");
}

#[test]
fn ffi_rejects_short_output_before_committing() {
    let s = Sandbox::new();
    assert_eq!(s.ffi("import", 0, A, SPACE - 1), "");
    assert!(!s.draft(1).exists());
    assert_eq!(s.ffi("import", 0, A, SPACE), "1:2:1:2:0");
    assert_eq!(s.ffi("delete", 1, &[], 0), "");
    assert_eq!(s.ffi("read", 0, &[], SPACE), "1:2:1:2:0");
}

#[test]
fn ffi_rejects_invalid_arguments_before_reading_or_writing() {
    let s = Sandbox::new();
    let root = CString::new(s.0.to_str().unwrap()).unwrap();
    let (dir, op) = (root.as_ptr(), c"import".as_ptr());
    let mut output = [0xaa; SPACE];
    let out = output.as_mut_ptr();
    let oversized = vec![0; MAX_BYTES + 1];
    for (d, o, data, len, dst) in [
        (null(), op, null(), 0, out),
        (dir, null(), null(), 0, out),
        (dir, op, null(), 1, out),
        (dir, op, A.as_ptr(), A.len(), null_mut()),
        (dir, op, oversized.as_ptr(), oversized.len(), out),
        (dir, c"\xff".as_ptr(), null(), 0, out),
    ] {
        assert_eq!(
            unsafe { crate::flclash_profile(d, o, 0, data, len, dst, output.len()) },
            0
        );
    }
    assert_eq!(output, [0xaa; SPACE]);
    assert!(!s.draft(1).exists());
}

#[test]
fn preview_is_bound_to_the_current_draft_and_never_writes_or_returns_the_candidate() {
    let s = Sandbox::new();
    let source = "proxies: [{name: Test, type: vmess, server: 192.0.2.1, port: 443, uuid: 00112233-4455-4677-8899-aabbccddeeff, cipher: auto, network: tcp, tls: true}]\nrules: [ignored]\n";
    assert_eq!(s.ffi("preview", 0, &[], SPACE), "stale");
    assert_eq!(s.ffi("import", 0, B, SPACE), "1:1:0:0:0");
    assert_eq!(s.ffi("preview", 1, &[], SPACE), "node");
    assert_eq!(s.ffi("import", 1, source.as_bytes(), SPACE), "2:1:0:1:1");
    let saved = fs::read(s.draft(2)).unwrap();
    assert_eq!(s.ffi("preview", 1, &[], SPACE), "stale");
    assert_eq!(s.ffi("preview", 2, B, SPACE), "storage");
    assert_eq!(s.ffi("preview", 2, &[], SPACE), "preview:2:1:0:1:1");
    assert_eq!(s.ffi("read", 0, &[], SPACE), "2:1:0:1:1");
    assert_eq!(fs::read(s.draft(2)).unwrap(), saved);
    let invalid = format!("{source}proxy-groups: [{{name: Bad, type: select, proxies: [Bad]}}]\n");
    assert_eq!(s.ffi("import", 2, invalid.as_bytes(), SPACE), "3:1:1:1:1");
    let saved = fs::read(s.draft(3)).unwrap();
    assert_eq!(s.ffi("preview", 3, &[], SPACE), "group");
    assert_eq!(fs::read(s.draft(3)).unwrap(), saved);
    assert_eq!(s.ffi("restore", 3, &[], SPACE), "4:1:0:1:0");
    assert_eq!(s.ffi("preview", 4, &[], SPACE), "preview:4:1:0:1:0");
    let extra = format!("{source}secret: private\n");
    assert_eq!(s.ffi("import", 4, extra.as_bytes(), SPACE), "5:1:0:1:1");
    assert_eq!(s.ffi("preview", 5, &[], SPACE), "scope");
    assert_eq!(s.ffi("delete", 5, &[], SPACE), "6:0:0:0:0");
    assert_eq!(s.ffi("preview", 6, &[], SPACE), "stale");
}

#[test]
fn handoff_rejects_restored_deleted_or_recreated_drafts_and_wrong_roots() {
    use handoff::{Handoff, prepare};
    use uuid::Uuid;
    let root = Sandbox::new();
    let a = Uuid::from_u128(1);
    let b = Uuid::from_u128(2);
    let dir = root.0.join("profile-handoff");
    assert_eq!(prepare(&root.0, a).unwrap(), 1);
    assert!(Handoff::acquire(&Sandbox::new().0, a, 1).is_err());
    assert_eq!(prepare(&root.0, b).unwrap(), 2);
    assert!(Handoff::acquire(&root.0, a, 1).is_err());
    assert!(Handoff::acquire(&root.0, b, 1).is_err());
    assert!(Handoff::acquire(&root.0, a, 2).is_err());
    let change = |op: &str, rev| {
        let mut store = handoff::load(&dir).unwrap();
        store.update(op, rev, &[]).unwrap();
        handoff::save(&dir, &store).unwrap();
        store.revision
    };
    assert_eq!(change("restore", 2), 3);
    assert!(Handoff::acquire(&root.0, a, 1).is_err());
    assert!(Handoff::acquire(&root.0, a, 3).is_ok());
    assert_eq!(change("delete", 3), 4);
    assert!(Handoff::acquire(&root.0, a, 3).is_err());
    assert!(Handoff::acquire(&root.0, a, 4).is_err());
    assert_eq!(prepare(&root.0, a).unwrap(), 5);
    assert!(Handoff::acquire(&root.0, a, 3).is_err());
    fs::remove_file(dir.join("draft")).unwrap();
    assert_eq!(prepare(&root.0, b).unwrap(), 1);
    assert!(Handoff::acquire(&root.0, a, 1).is_err());
    assert!(!root.0.join("profiles").exists());
}

#[test]
fn a_valid_container_with_different_bytes_is_not_the_requested_fixture() {
    let root = Sandbox::new();
    let owner = uuid::Uuid::from_u128(42);
    let rev = handoff::prepare(&root.0, owner).unwrap();
    let dir = root.0.join("profile-handoff");
    let file = dir.join("draft");
    let mut draft = handoff::load(&dir).unwrap();
    draft.current = Zeroizing::new(handoff::SOURCE.as_bytes().to_vec());
    handoff::save(&dir, &draft).unwrap();
    assert!(handoff::Handoff::acquire(&root.0, owner, rev).is_err());
    fs::write(&file, b"broken").unwrap();
    assert_eq!(handoff::prepare(&root.0, owner), Err(Failure::Corrupt));
    assert_eq!(fs::read(&file).unwrap(), b"broken");
}

#[test]
fn a_live_handoff_and_personal_draft_have_separate_locks_and_lifetimes() {
    let root = Sandbox::new();
    let owner = uuid::Uuid::from_u128(12);
    assert_eq!(root.call("import", 0, A), "1:2:1:2:0");
    let encrypted = fs::read(root.draft(1)).unwrap();
    let rev = handoff::prepare(&root.0, owner).unwrap();
    let lease = handoff::Handoff::acquire(&root.0, owner, rev).unwrap();
    let fixture = lease.read().unwrap();
    assert_eq!(fs::read(root.draft(1)).unwrap(), encrypted);
    assert_eq!(root.call("read", 0, &[]), "1:2:1:2:0");
    assert_eq!(root.call("delete", 1, &[]), "2:0:0:0:0");
    assert_eq!(lease.read().unwrap(), fixture);
}
