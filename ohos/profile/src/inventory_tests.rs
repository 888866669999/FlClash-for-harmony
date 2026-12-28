use super::*;
use std::fmt::Write as _;

fn page(selected: u32, offset: u32) -> Vec<u8> {
    let mut bytes = selected.to_le_bytes().to_vec();
    bytes.extend_from_slice(&offset.to_le_bytes());
    bytes
}

fn yaml_profile(nodes: usize, groups: usize) -> String {
    let mut yaml = String::from("proxies:\n");
    for index in 0..nodes {
        writeln!(yaml, "  - {{name: n{index}, type: ss}}").unwrap();
    }
    if groups == 0 {
        yaml.push_str("proxy-groups: []\n");
    } else {
        yaml.push_str("proxy-groups:\n");
        for index in 0..groups {
            writeln!(yaml, "  - {{name: g{index}, type: select, proxies: [n0]}}").unwrap();
        }
    }
    yaml
}

fn snapshot(root: &std::path::Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let mut files = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else {
                let relative = path.strip_prefix(root).unwrap().to_path_buf();
                files.push((relative, fs::read(&path).unwrap()));
            }
        }
    }
    files.sort();
    files
}

fn read_pair(s: &Sandbox, revision: u32, selected: u32, nodes: &str, groups: &str) {
    let before = snapshot(&s.dir());
    assert_eq!(s.ffi("nodes", revision, &page(selected, 0), SPACE), nodes);
    assert_eq!(s.ffi("groups", revision, &page(selected, 0), SPACE), groups);
    assert_eq!(snapshot(&s.dir()), before);
}

#[test]
fn inventory_distinguishes_stale_storage_and_allows_only_empty_page_zero() {
    let s = Sandbox::new();
    for operation in ["nodes", "groups"] {
        assert_eq!(s.ffi(operation, 0, &page(0, 0), SPACE), "stale");
    }
    let yaml = yaml_profile(12, 0);
    assert_eq!(s.call("import", 0, yaml.as_bytes()), "1:12:0:0:0");
    assert_eq!(s.ffi("groups", 1, &page(1, 0), SPACE), "groups:1:1:0:0");
    for operation in ["nodes", "groups"] {
        assert_eq!(s.ffi(operation, 0, &page(1, 0), SPACE), "stale");
        for selected in [0, 2] {
            assert_eq!(s.ffi(operation, 1, &page(selected, 0), SPACE), "stale");
        }
        for offset in [1, 13] {
            assert_eq!(s.ffi(operation, 1, &page(1, offset), SPACE), "storage");
        }
    }
    assert_eq!(s.ffi("nodes", 1, &page(1, 12), SPACE), "storage");
    assert_eq!(s.ffi("nodes", 1, &page(1, 24), SPACE), "storage");
    assert_eq!(s.ffi("groups", 1, &page(1, 12), SPACE), "storage");
    for len in [0usize, 4, 7, 9] {
        let mut input = page(1, 0);
        input.resize(len, 0);
        assert_eq!(s.ffi("nodes", 1, &input, SPACE), "storage");
    }
}

#[test]
fn inventory_maps_types_case_sensitively_and_hides_names_and_members() {
    let s = Sandbox::new();
    let yaml = r#"proxies:
  - {name: SENTINEL-n1, type: ss, server: SENTINEL, password: SENTINEL}
  - {name: SENTINEL-n2, type: wireguard}
  - {name: SENTINEL-n3, type: tailscale}
  - {name: SENTINEL-n4, type: SS}
  - {name: SENTINEL-n5, type: Mystery}
proxy-groups:
  - {name: SENTINEL-g1, type: select, proxies: [SENTINEL-a, SENTINEL-b]}
  - {name: SENTINEL-g2, type: url-test}
  - {name: SENTINEL-g3, type: fallback, proxies: []}
  - {name: SENTINEL-g4, type: load-balance, proxies: SENTINEL-a}
  - {name: SENTINEL-g5, type: smart, proxies: {SENTINEL-a: SENTINEL-b}}
  - {name: SENTINEL-g6, type: Select, proxies: [SENTINEL-a]}
  - {name: SENTINEL-g7, type: relay, proxies: [SENTINEL-a, {SENTINEL-k: SENTINEL-v}]}
  - {name: SENTINEL-g8, type: select, proxies: [SENTINEL-a, ""]}
  - {name: SENTINEL-g9, type: select, use: [SENTINEL-provider]}
  - {name: SENTINEL-g10, type: fallback, proxies: [SENTINEL-a], use: [SENTINEL-provider]}
  - {name: SENTINEL-g11, type: select, proxies: [SENTINEL-a, ~]}
"#;
    assert_eq!(s.call("import", 0, yaml.as_bytes()), "1:5:11:0:0");
    let nodes = s.ffi("nodes", 1, &page(1, 0), SPACE);
    assert_eq!(
        nodes,
        "nodes:1:1:0:5\nss\nwireguard\ntailscale\nother\nother"
    );
    let groups = s.ffi("groups", 1, &page(1, 0), SPACE);
    assert_eq!(
        groups,
        concat!(
            "groups:1:1:0:11\nselect:2\nurl-test:0\nfallback:0\nload-balance:-\n",
            "smart:-\nother:1\nother:-\nselect:-\nselect:0\nfallback:1\nselect:-"
        )
    );
    assert!(!nodes.contains("SENTINEL") && !groups.contains("SENTINEL"));
}

#[test]
fn inventory_pages_twelve_rows_and_one_remaining_row() {
    let s = Sandbox::new();
    let yaml = yaml_profile(13, 13);
    assert_eq!(s.call("import", 0, yaml.as_bytes()), "1:13:13:0:0");
    assert_eq!(
        s.ffi("nodes", 1, &page(1, 0), SPACE),
        format!("nodes:1:1:0:13{}", "\nss".repeat(12))
    );
    assert_eq!(
        s.ffi("nodes", 1, &page(1, 12), SPACE),
        "nodes:1:1:12:13\nss"
    );
    assert_eq!(s.ffi("nodes", 1, &page(1, 24), SPACE), "storage");
    assert_eq!(
        s.ffi("groups", 1, &page(1, 0), SPACE),
        format!("groups:1:1:0:13{}", "\nselect:1".repeat(12))
    );
    assert_eq!(
        s.ffi("groups", 1, &page(1, 12), SPACE),
        "groups:1:1:12:13\nselect:1"
    );
    assert_eq!(s.ffi("groups", 1, &page(1, 24), SPACE), "storage");
}

#[test]
fn inventory_tracks_catalog_lifecycle_without_changing_ciphertext() {
    let s = Sandbox::new();
    let a = b"proxies: [{name: a-node, type: ss}]\nproxy-groups: [{name: a-group, type: select, proxies: [a-node]}]\n";
    let b = b"proxies: [{name: b-node, type: http}, {name: b-node-2, type: ss}]\nproxy-groups: [{name: b-group, type: fallback, proxies: [b-node, b-node-2]}]\n";
    let c = b"proxies: [{name: c-node, type: trojan}]\n";
    assert_eq!(s.call("import", 0, a), "1:1:1:0:0");
    read_pair(&s, 1, 1, "nodes:1:1:0:1\nss", "groups:1:1:0:1\nselect:1");
    assert_eq!(s.call("add", 1, b), "2:1:1:0:0:1:1,2");
    read_pair(&s, 2, 1, "nodes:2:1:0:1\nss", "groups:2:1:0:1\nselect:1");
    s.call("rename", 2, &rename(1, "private-name"));
    let before = snapshot(&s.dir());
    let nodes = s.ffi("nodes", 3, &page(1, 0), SPACE);
    let groups = s.ffi("groups", 3, &page(1, 0), SPACE);
    assert_eq!(nodes, "nodes:3:1:0:1\nss");
    assert_eq!(groups, "groups:3:1:0:1\nselect:1");
    assert!(!nodes.contains("private-name") && !groups.contains("private-name"));
    assert_eq!(snapshot(&s.dir()), before);
    assert_eq!(s.ffi("nodes", 2, &page(1, 0), SPACE), "stale");
    assert_eq!(
        s.call("select", 3, &2u32.to_le_bytes()),
        "4:2:1:0:0:2:1,2\nprivate-name\n"
    );
    read_pair(
        &s,
        4,
        2,
        "nodes:4:2:0:2\nhttp\nss",
        "groups:4:2:0:1\nfallback:2",
    );
    assert_eq!(s.ffi("nodes", 4, &page(1, 0), SPACE), "stale");
    assert_eq!(
        s.call("select", 4, &1u32.to_le_bytes()),
        "5:1:1:0:0:1:1,2\nprivate-name\n"
    );
    read_pair(&s, 5, 1, "nodes:5:1:0:1\nss", "groups:5:1:0:1\nselect:1");
    s.call("import", 5, c);
    read_pair(&s, 6, 1, "nodes:6:1:0:1\ntrojan", "groups:6:1:0:0");
    s.call("restore", 6, &[]);
    read_pair(&s, 7, 1, "nodes:7:1:0:1\nss", "groups:7:1:0:1\nselect:1");
    s.call("delete", 7, &[]);
    read_pair(
        &s,
        8,
        2,
        "nodes:8:2:0:2\nhttp\nss",
        "groups:8:2:0:1\nfallback:2",
    );
    s.call("delete", 8, &[]);
    for operation in ["nodes", "groups"] {
        assert_eq!(s.ffi(operation, 9, &page(2, 0), SPACE), "stale");
    }
}

#[test]
fn group_details_resolve_forward_references_and_never_expand_cycles_or_providers() {
    let s = Sandbox::new();
    let source = r#"proxy-groups:
  - {name: first, type: select, proxies: [second, first, '节点', DIRECT, GLOBAL, unknown, '节点', third, fourth, fifth, REJECT-DROP, PASS, last]}
  - {name: second, type: fallback, proxies: [first], use: [hidden]}
  - {name: third, type: hidden, proxies: [null]}
  - {name: fourth, type: select, proxies: []}
  - {name: fifth, type: smart, use: [hidden]}
proxies: [{name: '节点', type: vmess}, {name: last, type: hidden}]
"#;
    assert_eq!(s.call("import", 0, source.as_bytes()), "1:2:5:0:0");
    let before = snapshot(&s.dir());
    let members = |id: u32, offset| {
        let mut input = page(1, offset);
        input.extend_from_slice(&id.to_le_bytes());
        s.ffi("members", 1, &input, SPACE)
    };
    assert_eq!(
        members(1, 0),
        concat!(
            "members:1:1:0:13:1\ngroup:2:fallback\ngroup:1:select\nnode:1:vmess",
            "\nbuiltin:DIRECT\nmissing\nmissing\nnode:1:vmess\ngroup:3:other\ngroup:4:select",
            "\ngroup:5:smart\nbuiltin:REJECT-DROP\nbuiltin:PASS"
        )
    );
    assert_eq!(members(1, 12), "members:1:1:12:13:1\nnode:2:other");
    assert_eq!(members(2, 0), "members:1:1:0:1:2\ngroup:1:select");
    for id in [4, 5] {
        assert_eq!(members(id, 0), format!("members:1:1:0:0:{id}"));
    }
    for (id, offset) in [(0, 0), (1, 1), (1, 24), (2, 12), (3, 0), (6, 0)] {
        assert_eq!(members(id, offset), "storage");
    }
    assert_eq!(s.ffi("members", 1, &page(1, 0), SPACE), "storage");
    assert_eq!(snapshot(&s.dir()), before);
}
