use super::*;

const V: &[u8] = b"proxies: [{name: Test, type: vmess, server: 192.0.2.1, port: 443, uuid: 00112233-4455-4677-8899-aabbccddeeff, cipher: auto, network: tcp, tls: true}]\nrules: [ignored]\n";

#[test]
fn single_profile_suffix_select_validation_and_duplicate_operations() {
    let s = Sandbox::new();
    assert_eq!(s.call("read", 99, &[]), "0:0:0:0:0");
    assert_eq!(s.call("add", 0, A), "stale");
    assert_eq!(s.call("select", 0, &1u32.to_le_bytes()), "stale");
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    assert_eq!(s.call("import", 1, B), "stale");
    assert_eq!(s.call("add", 2, A), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("read", 0, &[]), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("import", 3, B), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("select", 3, &1u32.to_le_bytes()), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("select", 3, &[]), "storage");
    assert_eq!(s.call("select", 3, &[0; 5]), "storage");
    assert_eq!(s.call("select", 3, &99u32.to_le_bytes()), "stale");
    assert_eq!(s.call("select", 3, &3u32.to_le_bytes()), "4:2:1:2:0:3:1,3");
    assert_eq!(s.call("select", 4, &3u32.to_le_bytes()), "4:2:1:2:0:3:1,3");
    assert_eq!(s.call("select", 3, &3u32.to_le_bytes()), "stale");
    assert_eq!(s.call("read", 0, &[]), "4:2:1:2:0:3:1,3");
    let old = Sandbox::new();
    assert_eq!(old.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(old.call("import", 1, B), "2:1:0:0:1");
    assert_eq!(old.call("restore", 2, &[]), "3:2:1:2:0");
    assert_eq!(old.call("restore", 3, &[]), "stale");
    assert_eq!(old.call("delete", 3, &[]), "4:0:0:0:0");
    assert_eq!(old.call("read", 0, &[]), "4:0:0:0:0");
}

#[test]
fn delete_autoselects_first_remaining_and_last_delete_restores_empty_format() {
    let s = Sandbox::new();
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    assert_eq!(s.call("add", 2, A), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("add", 3, B), "4:1:0:0:1:1:1,3,4");
    assert_eq!(
        s.call("select", 4, &3u32.to_le_bytes()),
        "5:2:1:2:0:3:1,3,4"
    );
    assert_eq!(s.call("import", 5, B), "6:1:0:0:1:3:1,3,4");
    assert_eq!(s.call("delete", 5, &[]), "stale");
    assert_eq!(s.call("delete", 6, &[]), "7:1:0:0:1:1:1,4");
    assert_eq!(s.call("delete", 7, &[]), "8:1:0:0:0:4:4");
    assert_eq!(s.call("restore", 8, &[]), "stale");
    assert_eq!(s.call("delete", 8, &[]), "9:0:0:0:0");
    assert_eq!(s.call("add", 9, A), "stale");
    assert_eq!(s.call("preview", 9, &[]), "stale");
    assert_eq!(s.call("read", 0, &[]), "9:0:0:0:0");
}

#[test]
fn profiles_keep_history_preview_and_export_isolated_across_switch_and_aba() {
    let s = Sandbox::new();
    let path = s.0.join("output.yaml");
    let save = |revision| export::save(&s.0, revision, File::create(&path).unwrap());
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    assert_eq!(s.call("add", 2, V), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("preview", 3, &[]), "node");
    assert_eq!(save(3), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), B);
    assert_eq!(s.call("select", 3, &3u32.to_le_bytes()), "4:1:0:1:0:3:1,3");
    assert_eq!(s.call("preview", 4, &[]), "preview:4:1:0:1:0:3:1,3");
    assert_eq!(save(4), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), V);
    assert_eq!(s.call("restore", 4, &[]), "stale");
    assert_eq!(s.call("select", 4, &1u32.to_le_bytes()), "5:1:0:0:1:1:1,3");
    for revision in [2, 3, 4] {
        assert_eq!(s.call("preview", revision, &[]), "stale");
        assert_eq!(s.call("restore", revision, &[]), "stale");
        assert_eq!(save(revision), Err(Failure::Stale));
        assert!(fs::read(&path).unwrap().is_empty());
    }
    assert_eq!(s.call("preview", 5, &[]), "node");
    assert_eq!(save(5), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), B);
    assert_eq!(s.call("restore", 5, &[]), "6:2:1:2:0:1:1,3");
    assert_eq!(s.call("restore", 6, &[]), "stale");
    assert_eq!(save(6), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), A);
    assert_eq!(s.call("select", 6, &3u32.to_le_bytes()), "7:1:0:1:0:3:1,3");
    assert_eq!(s.call("preview", 7, &[]), "preview:7:1:0:1:0:3:1,3");
    assert_eq!(save(7), Ok(true));
    assert_eq!(fs::read(&path).unwrap(), V);
    for revision in [4, 5, 6] {
        assert_eq!(s.call("preview", revision, &[]), "stale");
        assert_eq!(s.call("restore", revision, &[]), "stale");
        assert_eq!(save(revision), Err(Failure::Stale));
    }
    assert!(fs::read(&path).unwrap().is_empty());
    assert_eq!(s.call("restore", 7, &[]), "stale");
}

#[test]
fn add_validates_syntax_allows_duplicates_and_recovers_after_full() {
    let s = Sandbox::new();
    let ids = |list: &[u32]| {
        list.iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",")
    };
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("add", 1, B), "2:2:1:2:0:1:1,2");
    assert_eq!(s.call("add", 2, b"secret: ["), "syntax");
    assert_eq!(s.call("read", 0, &[]), "2:2:1:2:0:1:1,2");
    for id in 3u32..=32 {
        let all: Vec<u32> = (1..=id).collect();
        assert_eq!(
            s.call("add", id - 1, B),
            format!("{}:2:1:2:0:1:{}", id, ids(&all))
        );
    }
    assert_eq!(s.call("add", 32, B), "full");
    assert_eq!(s.call("add", 31, B), "stale");
    assert_eq!(
        s.call("read", 0, &[]),
        format!("32:2:1:2:0:1:{}", ids(&(1..=32u32).collect::<Vec<_>>()))
    );
    let rest: Vec<u32> = (2..=32).collect();
    assert_eq!(
        s.call("delete", 32, &[]),
        format!("33:1:0:0:0:2:{}", ids(&rest))
    );
    let mut after = rest;
    after.push(34);
    assert_eq!(
        s.call("add", 33, B),
        format!("34:1:0:0:0:2:{}", ids(&after))
    );
    assert_eq!(
        s.call("read", 0, &[]),
        format!("34:1:0:0:0:2:{}", ids(&after))
    );
}

#[test]
fn ffi_requires_full_capacity_without_side_effects() {
    let s = Sandbox::new();
    assert_eq!(s.ffi("import", 0, A, 416), "");
    assert_eq!(s.ffi("import", 0, A, SPACE - 1), "");
    assert_eq!(s.call("read", 0, &[]), "0:0:0:0:0");
    assert_eq!(s.ffi("import", 0, A, SPACE), "1:2:1:2:0");
    assert_eq!(s.ffi("import", 1, B, SPACE), "2:1:0:0:1");
    assert_eq!(s.ffi("add", 2, V, SPACE - 1), "");
    assert_eq!(s.call("read", 0, &[]), "2:1:0:0:1");
    assert_eq!(s.ffi("add", 2, V, SPACE), "3:1:0:0:1:1:1,3");
}

#[test]
fn concurrent_switch_and_replacement_commit_one_revision_and_preserve_profiles() {
    let s = Sandbox::new();
    assert_eq!(s.call("import", 0, A), "1:2:1:2:0");
    assert_eq!(s.call("import", 1, B), "2:1:0:0:1");
    assert_eq!(s.call("add", 2, V), "3:1:0:0:1:1:1,3");
    assert_eq!(s.call("select", 3, &3u32.to_le_bytes()), "4:1:0:1:0:3:1,3");
    assert_eq!(s.call("import", 4, A), "5:2:1:2:1:3:1,3");
    assert_eq!(s.call("select", 5, &1u32.to_le_bytes()), "6:1:0:0:1:1:1,3");
    let barrier = std::sync::Barrier::new(2);
    let (selected, replaced) = std::thread::scope(|scope| {
        let switch = scope.spawn(|| {
            barrier.wait();
            s.call("select", 6, &3u32.to_le_bytes())
        });
        let replace = scope.spawn(|| {
            barrier.wait();
            s.call("import", 6, V)
        });
        (switch.join().unwrap(), replace.join().unwrap())
    });
    let path = s.0.join("output.yaml");
    let reopen = |revision: u32, expected: &[u8]| {
        assert_eq!(
            export::save(&s.0, revision, File::create(&path).unwrap()),
            Ok(true)
        );
        assert_eq!(fs::read(&path).unwrap(), expected);
    };
    match (selected.as_str(), replaced.as_str()) {
        ("7:2:1:2:1:3:1,3", "stale") => {
            assert_eq!(s.call("read", 0, &[]), "7:2:1:2:1:3:1,3");
            reopen(7, A);
            assert_eq!(s.call("select", 7, &1u32.to_le_bytes()), "8:1:0:0:1:1:1,3");
            reopen(8, B);
            assert_eq!(s.call("select", 8, &3u32.to_le_bytes()), "9:2:1:2:1:3:1,3");
            reopen(9, A);
            assert_eq!(s.call("restore", 9, &[]), "10:1:0:1:0:3:1,3");
            reopen(10, V);
        }
        ("stale", "7:1:0:1:1:1:1,3") => {
            assert_eq!(s.call("read", 0, &[]), "7:1:0:1:1:1:1,3");
            reopen(7, V);
            assert_eq!(s.call("select", 7, &3u32.to_le_bytes()), "8:2:1:2:1:3:1,3");
            reopen(8, A);
            assert_eq!(s.call("select", 8, &1u32.to_le_bytes()), "9:1:0:1:1:1:1,3");
            reopen(9, V);
            assert_eq!(s.call("restore", 9, &[]), "10:1:0:0:0:1:1,3");
            reopen(10, B);
        }
        other => panic!("unexpected concurrent results: {other:?}"),
    }
}

#[test]
fn renaming_one_document_retains_history_and_invalidates_old_reads() {
    let s = Sandbox::new();
    let label = rename(1, "办公:🦊,A");
    assert_eq!(s.call("rename", 0, &label), "stale");
    s.call("import", 0, A);
    s.call("import", 1, V);
    let named = "3:1:0:1:1:1:1\n办公:🦊,A";
    assert_eq!(s.ffi("rename", 2, &label, SPACE), named);
    assert_eq!(s.call("read", 0, &[]), named);
    assert_eq!(s.call("preview", 2, &[]), "stale");
    assert!(matches!(vault::current(&s.dir(), 2), Err(Failure::Stale)));
    assert_eq!(s.call("preview", 3, &[]), format!("preview:{named}"));
    assert_eq!(s.call("rename", 3, &label), named);
    assert_eq!(s.call("restore", 3, &[]), "4:2:1:2:0:1:1\n办公:🦊,A");
    assert_eq!(s.call("import", 4, B), "5:1:0:0:1:1:1\n办公:🦊,A");
    assert_eq!(s.call("delete", 5, &[]), "6:0:0:0:0");
    assert_eq!(s.call("import", 6, B), "7:1:0:0:0");
    assert_eq!(s.call("rename", 5, &label), "stale");
}

#[test]
fn names_follow_the_selected_id_and_upstream_numbering() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    s.call("add", 1, B);
    assert_eq!(s.call("rename", 2, &rename(2, "Away")), "stale");
    assert_eq!(
        s.call("rename", 2, &rename(1, "Home(9)")),
        "3:2:1:2:0:1:1,2\nHome(9)\n"
    );
    s.call("select", 3, &2u32.to_le_bytes());
    assert_eq!(s.call("rename", 3, &rename(1, "Late")), "stale");
    let second = "5:1:0:0:0:2:1,2\nHome(9)\nHome(10)";
    assert_eq!(s.call("rename", 4, &rename(2, "Home(9)")), second);
    assert_eq!(s.call("rename", 5, &rename(2, "Home(9)")), second);
    assert_eq!(
        s.call("rename", 5, &rename(2, "home(9)")),
        "6:1:0:0:0:2:1,2\nHome(9)\nhome(9)"
    );
    assert_eq!(s.call("add", 6, V), "7:1:0:0:0:2:1,2,7\nHome(9)\nhome(9)\n");
    assert_eq!(s.call("delete", 7, &[]), "8:2:1:2:0:1:1,7\nHome(9)\n");
    assert_eq!(s.call("delete", 8, &[]), "9:1:0:1:0:7:7");
}

#[test]
fn repeated_names_do_not_split_emoji_or_combining_sequences() {
    let s = Sandbox::new();
    let stem = "日".repeat(59);
    let label = format!("{stem}👨‍💻");
    s.call("import", 0, A);
    s.call("rename", 1, &rename(1, &label));
    s.call("add", 2, B);
    s.call("select", 3, &3u32.to_le_bytes());
    assert_eq!(
        s.call("rename", 4, &rename(3, &label)),
        format!("5:1:0:0:0:3:1,3\n{label}\n{stem}(1)")
    );
    s.call("add", 5, A);
    s.call("select", 6, &6u32.to_le_bytes());
    assert_eq!(
        s.call("rename", 7, &rename(6, &label)),
        format!("8:2:1:2:0:6:1,3,6\n{label}\n{stem}(1)\n{stem}(2)")
    );
}

#[test]
fn names_reject_malformed_text_without_migrating_content() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    for name in [
        "",
        "  ",
        " leading",
        "trailing　",
        "a\u{202e}b",
        "\u{200d}",
        "a\nB",
        "a\0b",
        "a/b",
        "a\\b",
        "\u{200b}",
        &"😁".repeat(33),
    ] {
        assert_eq!(s.ffi("rename", 1, &rename(1, name), SPACE), "name");
    }
    for input in [
        &[][..],
        &[1, 0, 0, 0, 0],
        &[1, 0, 0, 0, 0, 216],
        &[1, 0, 0, 0, 0, 220],
    ] {
        assert_eq!(s.call("rename", 1, input), "name");
    }
    assert_eq!(s.call("read", 0, &[]), "1:2:1:2:0");
    assert!(!s.dir().join("versions").exists());
}

#[test]
fn every_name_can_use_all_192_bytes_in_one_ffi_reply() {
    let s = Sandbox::new();
    s.call("import", 0, A);
    let mut revision = 1;
    let mut names = Vec::new();
    for index in 0..32u32 {
        let mut id = 1;
        if index != 0 {
            s.call("add", revision, A);
            id = revision + 1;
            s.call("select", id, &id.to_le_bytes());
            revision += 2;
        }
        let label = char::from_u32(0x4e00 + index)
            .unwrap()
            .to_string()
            .repeat(64);
        let result = s.ffi("rename", revision, &rename(id, &label), SPACE);
        names.push(label);
        assert_eq!(result.split_once('\n').unwrap().1, names.join("\n"));
        revision += 1;
    }
    assert_eq!(
        s.ffi("read", 0, &[], SPACE).split_once('\n').unwrap().1,
        names.join("\n")
    );
}
