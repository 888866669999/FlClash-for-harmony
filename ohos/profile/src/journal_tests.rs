use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

const OWNER: &str = "20ceaaa3-b5be-4d4a-99a2-ffe243e83263";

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
        Trial::open(&self.0, Uuid::parse_str(OWNER).unwrap()).unwrap()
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
                c"open".as_ptr(),
                0,
                token.as_ptr(),
                token.len(),
                out.as_mut_ptr(),
                out.len(),
            )
        };
        assert_eq!(size, 0);
        assert!(!root.0.join("profile-trial").exists());
    }
    assert!(call("open", 0, b"not-a-ticket").is_err());
    assert_eq!(call("open", 0, token).unwrap(), "0");
    assert!(Trial::open(&root.0, Uuid::nil()).is_err());
    assert!(call("open", 0, token).is_err());
    assert!(call("stage", 257, token).is_err());
    assert!(call("close", 0, b"1c6a08b3-aa4b-42e1-b8c0-fbcf7fbc3937").is_err());
    let digest = call("stage", 1, token).unwrap();
    assert_eq!(
        call("confirm", 1, format!("{OWNER}:{digest}").as_bytes()).unwrap(),
        "ok"
    );
    assert!(call("close", 0, token).is_ok());
    assert!(call("confirm", 1, token).is_err());
    assert_eq!(root.trial().record.good, 1);
}

#[test]
fn tampering_or_missing_files_never_become_a_new_baseline() {
    let root = Sandbox::new();
    let mut t = root.trial();
    let hash = t.advance("stage", 1, None).unwrap();
    let path = t.directory.join("sample-1.yaml");
    let wrong = fixture(1).unwrap().replace("192.0.2.1", "192.0.2.3");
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
    assert!(Trial::open(&root.0, Uuid::nil()).is_err());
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
