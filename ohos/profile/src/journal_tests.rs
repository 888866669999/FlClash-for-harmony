use super::*;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

const OWNER: &str = "20ceaaa3-b5be-4d4a-99a2-ffe243e83263";

const OTHER: &str = "1c6a08b3-aa4b-42e1-b8c0-fbcf7fbc3937";

struct Sandbox(PathBuf);

impl Sandbox {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("flclash-trial-{}-{id}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let files = root.join("files");
        fs::create_dir(&files).unwrap();
        Self(files)
    }

    fn trial(&self) -> Trial {
        let owner = Uuid::parse_str(OWNER).unwrap();
        let revision = handoff::prepare(&self.0, owner).unwrap();
        Trial::open(&self.0, owner, revision).unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(self.0.parent().unwrap()).unwrap();
    }
}

#[test]
fn lost_ack_cannot_promote_pending_or_replace_last_good() {
    let root = Sandbox::new();
    let mut t = root.trial();
    let a = t.advance("stage", 1, None).unwrap();
    assert_eq!(a.len(), 64);
    assert!(t.advance("restore", 1, None).is_err());
    assert!(t.advance("confirm", 2, Some(&a)).is_err());
    drop(t);
    let mut t = root.trial();
    assert_eq!(t.record.good, 0);
    assert!(t.advance("stage", 2, None).is_err());
    assert_eq!(t.advance("stage", 1, None).unwrap(), a);
    t.advance("confirm", 1, Some(&a)).unwrap();
    let b = t.advance("stage", 2, None).unwrap();
    assert_ne!(a, b);
    assert!(t.advance("confirm", 2, Some(&a)).is_err());
    drop(t);
    let mut t = root.trial();
    assert_eq!((t.record.good, t.record.pending), (1, 2));
    assert!(t.advance("stage", 2, None).is_err());
    assert!(t.advance("confirm", 2, Some(&b)).is_err());
    assert_eq!(t.advance("restore", 1, None).unwrap(), a);
    assert!(t.advance("confirm", 1, Some(&b)).is_err());
    t.advance("confirm", 1, Some(&a)).unwrap();
    assert!(t.advance("confirm", 1, Some(&a)).is_err());
    assert_eq!(t.advance("stage", 2, None).unwrap(), b);
    t.advance("confirm", 2, Some(&b)).unwrap();
    drop(t);
    let t = root.trial();
    assert_eq!((t.record.good, t.record.pending), (2, 0));
    assert!(!root.0.join("profiles").exists());
}

#[test]
fn no_cross_process_or_stale_owner_access() {
    let root = Sandbox::new();
    let token = OWNER.as_bytes();
    let call = |op, rev, bytes: &[u8]| request(&root.0, op, rev, bytes);
    #[cfg(feature = "apply-lab")]
    {
        let path = std::ffi::CString::new(root.0.to_str().unwrap()).unwrap();
        let mut out = [0u8; 63];
        let size = unsafe {
            crate::flclash_profile_trial(
                path.as_ptr(),
                c"prepare".as_ptr(),
                0,
                token.as_ptr(),
                token.len(),
                out.as_mut_ptr(),
                out.len(),
            )
        };
        assert_eq!(size, 0);
        assert!(!root.0.join("profile-handoff").exists());
    }
    assert!(call("prepare", 0, b"not-a-ticket").is_err());
    assert!(call("prepare", 1, token).is_err());
    assert!(call("prepare", 0, format!("{OWNER}:extra").as_bytes()).is_err());
    assert!(call("open", 1, token).is_err());
    assert_eq!(call("prepare", 0, token).unwrap(), "1");
    assert!(!root.0.join("profile-runtime").exists());
    assert!(call("open", 0, token).is_err());
    assert!(call("open", 1, OTHER.as_bytes()).is_err());
    assert!(call("open", 2, token).is_err());
    assert!(!root.0.join("profile-trial").exists());
    assert_eq!(call("open", 1, token).unwrap(), "stage");
    assert!(call("prepare", 0, OTHER.as_bytes()).is_err());
    assert!(call("open", 1, token).is_err());
    assert!(call("stage", 257, token).is_err());
    assert!(call("close", 0, OTHER.as_bytes()).is_err());
    let digest = call("stage", 1, token).unwrap();
    assert_eq!(call("close", 0, token).unwrap(), "ok");
    assert_eq!(call("open", 1, token).unwrap(), "stage");
    assert_eq!(call("stage", 1, token).unwrap(), digest);
    assert_eq!(
        call("confirm", 1, format!("{OWNER}:{digest}").as_bytes()).unwrap(),
        "ok"
    );
    assert!(call("close", 0, token).is_ok());
    assert!(call("confirm", 1, token).is_err());
    let home = root.0.join("profile-runtime/trial");
    let marker = home.join("accepted.json");
    fs::write(&marker, b"still in use").unwrap();
    assert_eq!(call("verify", 1, token).unwrap(), "ok");
    assert!(RuntimeHome::acquire(&root.0).is_err());
    assert_eq!(call("open", 1, token).unwrap(), "restore");
    assert_eq!(fs::read(marker).unwrap(), b"still in use");
    assert_eq!(call("close", 0, token).unwrap(), "ok");
    let mut t = root.trial();
    t.advance("restore", 1, None).unwrap();
    t.advance("confirm", 1, Some(&digest)).unwrap();
    t.advance("stage", 2, None).unwrap();
    drop(t);
    assert_eq!(call("open", 1, token).unwrap(), "recover");
    assert!(call("stage", 2, token).is_err());
    assert_eq!(call("restore", 1, token).unwrap(), digest);
    assert_eq!(call("close", 0, token).unwrap(), "ok");
    assert!(call("verify", 1, token).is_err());
    Record {
        good: 0,
        pending: 2,
    }
    .write(&root.0.join("profile-trial"))
    .unwrap();
    assert_eq!(call("open", 1, token), Err(Failure::Corrupt));
}

#[test]
fn runtime_refuses_another_root_and_non_directory_without_modifying_it() {
    let root = Sandbox::new();
    let other = Sandbox::new();
    let home = root.0.join("profile-runtime/trial");
    let runtime = RuntimeHome::acquire(&root.0).unwrap();
    assert_eq!(runtime.check(&other.0), Err(Failure::Stale));
    assert!(!other.0.join("profile-runtime").exists());
    fs::remove_dir(&home).unwrap();
    assert_eq!(runtime.check(&root.0), Err(Failure::Storage));
    fs::write(&home, b"keep").unwrap();
    drop(runtime);
    assert!(RuntimeHome::acquire(&root.0).is_err());
    assert_eq!(fs::read(home).unwrap(), b"keep");
}

#[cfg(unix)]
#[test]
fn runtime_does_not_follow_a_redirect_or_reuse_a_replacement() {
    use std::os::unix::fs::symlink;
    let root = Sandbox::new();
    let home = root.0.join("profile-runtime/trial");
    let runtime = RuntimeHome::acquire(&root.0).unwrap();
    fs::remove_dir(&home).unwrap();
    fs::create_dir(&home).unwrap();
    assert_eq!(runtime.check(&root.0), Err(Failure::Storage));
    drop(runtime);
    let marker = root.0.join("keep");
    fs::write(&marker, b"keep").unwrap();
    fs::remove_dir(&home).unwrap();
    symlink(&root.0, &home).unwrap();
    assert!(RuntimeHome::acquire(&root.0).is_err());
    fs::remove_file(&home).unwrap();
    fs::create_dir(&home).unwrap();
    symlink(&root.0, home.join("accepted")).unwrap();
    let _runtime = RuntimeHome::acquire(&root.0).unwrap();
    assert_eq!(fs::read(marker).unwrap(), b"keep");
}

#[test]
fn tampering_or_missing_files_never_become_a_new_baseline() {
    let root = Sandbox::new();
    let mut t = root.trial();
    let hash = t.advance("stage", 1, None).unwrap();
    let path = t.directory.join("sample-1.yaml");
    let wrong = derive(SOURCE.as_bytes())
        .unwrap()
        .replace("192.0.2.1", "192.0.2.3");
    fs::write(&path, &wrong).unwrap();
    assert!(t.advance("confirm", 1, Some(&hash)).is_err());
    drop(t);
    let mut t = root.trial();
    assert!(t.advance("stage", 1, None).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), wrong);
    fs::remove_file(path).unwrap();
    assert!(t.advance("stage", 1, None).is_err());
    let journal = t.directory.join("journal");
    fs::write(&journal, [0; 38]).unwrap();
    assert!(t.advance("stage", 1, None).is_err());
    drop(t);
    assert!(Trial::open(&root.0, Uuid::parse_str(OWNER).unwrap(), 1).is_err());
}

#[test]
fn receipts_match_concord_host_text_not_the_candidate_file() {
    let root = Sandbox::new();
    let mut t = root.trial();
    let digest = t.advance("stage", 1, None).unwrap();
    let yaml = fs::read(t.directory.join("sample-1.yaml")).unwrap();
    // Concord OHOS config.apply receipts for the two built-in samples.
    assert_eq!(
        digest,
        "779b95064043266e1a5cb56696cd6bba9cdb66f67eb9eb7406528164da68aed9"
    );
    t.advance("confirm", 1, Some(&digest)).unwrap();
    assert_eq!(
        t.advance("stage", 2, None).unwrap(),
        "ce866f018027947f3d3ef783c277f3b3574b6f9f1aa1fa0d694015dfdaa48d0f"
    );
    assert_ne!(
        digest,
        Sha256::digest(yaml)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<Vec<_>>()
            .join("")
    );
}

#[test]
fn process_handoff_releases_both_locks_on_exit_without_close() {
    const KEY: &str = "FLCLASH_TEST_HANDOFF_ROOT";
    let token = OWNER.as_bytes();
    if let Some(root) = std::env::var_os(KEY) {
        let root = PathBuf::from(root);
        let call = |op, n| request(&root, op, n, token);
        match std::env::var("FLCLASH_TEST_HANDOFF_MODE").unwrap().as_str() {
            "busy" => {
                assert_eq!(call("prepare", 0), Err(Failure::Storage));
                assert_eq!(call("open", 1), Err(Failure::Storage));
                let (_, lock) = open_directory(&root, "profile-trial").unwrap();
                assert!(lock.try_lock().is_err());
            }
            "owned" => {
                assert_eq!(call("open", 1), Err(Failure::Storage));
                assert!(root.join("profile-runtime/trial/live").is_file());
            }
            "lost" => {
                assert_eq!(call("open", 1).unwrap(), "stage");
                let home = root.join("profile-runtime/trial");
                assert!(!home.join("live").exists());
                fs::create_dir(home.join("accepted")).unwrap();
                fs::write(home.join("accepted/b.body"), b"unconfirmed").unwrap();
                fs::write(home.join("accepted.json"), b"B").unwrap();
                fs::write(home.join(".accepted.json.1.ab.tmp"), b"orphan").unwrap();
                let a = call("stage", 1).unwrap();
                request(&root, "confirm", 1, format!("{OWNER}:{a}").as_bytes()).unwrap();
                assert_ne!(a, call("stage", 2).unwrap());
            }
            _ => unreachable!(),
        }
        return;
    }
    let root = Sandbox::new();
    let child = |mode| {
        let result = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "journal::tests::process_handoff_releases_both_locks_on_exit_without_close",
            ])
            .env(KEY, &root.0)
            .env("FLCLASH_TEST_HANDOFF_MODE", mode)
            .output()
            .unwrap();
        assert!(
            result.status.success() && String::from_utf8_lossy(&result.stdout).contains("1 passed"),
            "{result:?}"
        );
    };
    let t = root.trial();
    child("busy");
    drop(t);
    let lease = RuntimeHome::acquire(&root.0).unwrap();
    let home = root.0.join("profile-runtime/trial");
    fs::write(home.join("live"), b"pinned").unwrap();
    child("owned");
    drop(lease);
    child("lost");
    assert!(request(&root.0, "verify", 1, token).is_err());
    assert_eq!(fs::read(home.join("accepted.json")).unwrap(), b"B");
    let _lease = RuntimeHome::acquire(&root.0).unwrap();
    assert_eq!(fs::read_dir(&home).unwrap().count(), 0);
    let next = Uuid::parse_str(OTHER).unwrap();
    assert_eq!(handoff::prepare(&root.0, next).unwrap(), 2);
    let mut t = Trial::open(&root.0, next, 2).unwrap();
    assert_eq!((t.record.good, t.record.pending), (1, 2));
    assert!(t.advance("stage", 2, None).is_err());
    let a = t.advance("restore", 1, None).unwrap();
    t.advance("confirm", 1, Some(&a)).unwrap();
    assert_ne!(t.advance("stage", 2, None).unwrap(), a);
    assert_eq!(t.advance("restore", 1, None).unwrap(), a);
    t.advance("confirm", 1, Some(&a)).unwrap();
    drop(t);
    assert_eq!(
        request(&root.0, "verify", 2, OTHER.as_bytes()).unwrap(),
        "ok"
    );
    assert!(request(&root.0, "verify", 1, token).is_err());
    assert!(request(&root.0, "verify", 2, token).is_err());
    assert!(!root.0.join("profiles").exists());
}

#[test]
fn missing_draft_blocks_b_without_blocking_rollback_to_a() {
    let root = Sandbox::new();
    let mut t = root.trial();
    let a = t.advance("stage", 1, None).unwrap();
    t.advance("confirm", 1, Some(&a)).unwrap();
    fs::remove_file(root.0.join("profile-handoff/draft")).unwrap();
    assert_eq!(t.advance("stage", 2, None), Err(Failure::Stale));
    assert!(!t.directory.join("sample-2.yaml").exists());
    assert_eq!(t.advance("restore", 1, None).unwrap(), a);
    t.advance("confirm", 1, Some(&a)).unwrap();
    drop(t);
    assert!(request(&root.0, "verify", 1, OWNER.as_bytes()).is_err());
}
