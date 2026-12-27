use super::*;
use crate::inspect::checked;
use concord_config::{LoadOptions, Platform, group::GroupKind, load_str};

const SOURCE: &str = "proxies:
  - name: Remote
    type: vmess
    network: tcp
    server: 192.0.2.1
    port: 443
    uuid: 00112233-4455-4677-8899-aabbccddeeff
    cipher: auto
    alterId: 0
    tls: true
proxy-groups:
  - {name: Original, type: select, proxies: [Remote]}
rules:
  - MATCH,DIRECT
";

fn preview(input: &str) -> Result<String, Reason> {
    let (text, counts) = checked(input.as_bytes()).unwrap();
    derive(text, &counts)
}

#[test]
fn concord_loads_one_explicit_selector_without_direct_or_side_effects() {
    let yaml = preview(SOURCE).unwrap();
    for text in ["Original", "Remote", "DIRECT", "COMPATIBLE"] {
        assert!(!yaml.contains(text));
    }
    let options = LoadOptions {
        platform: Platform::Ohos,
        capabilities: capabilities(),
        ..Default::default()
    };
    let p = load_str(&yaml, &options).unwrap();
    assert!(p.warnings().is_empty());
    assert!(p.quarantined.is_empty() && p.refused_groups.is_empty());
    assert!(!p.refuse_all && !p.store_selected && !p.dns.enable && !p.tun.enable);
    assert!(p.proxy_providers.is_empty() && p.rule_providers.is_empty());
    assert!(p.modules.is_empty() && p.sub_rules.is_empty());
    assert_eq!(p.proxies.len(), 1);
    let def = &p.proxies[0];
    assert_eq!(def.name, "TEST-NODE");
    assert!(def.ignored.is_empty() && def.smux.is_none() && !def.common.udp);
    let ProxyKind::Vmess(opts) = &def.kind else {
        panic!("expected VMess")
    };
    assert_eq!(opts.server, "192.0.2.1");
    assert_eq!(opts.port, 443);
    assert_eq!(opts.uuid, "00112233-4455-4677-8899-aabbccddeeff");
    assert_eq!(opts.cipher, "auto");
    assert_eq!(opts.alter_id, 0);
    assert!(opts.tls.enabled && !opts.tls.skip_cert_verify && opts.transport == Transport::Tcp);
    assert_eq!(p.groups.len(), 1);
    let g = &p.groups[0];
    assert_eq!(g.name, "GLOBAL");
    assert_eq!(g.kind, GroupKind::Select);
    assert_eq!(g.proxies, ["TEST-NODE"]);
    assert_eq!(g.empty_fallback, "REJECT");
    assert!(g.explicit_empty_fallback && g.disable_udp && !g.builtin_global);
    assert!(!g.include_all && g.use_providers.is_empty() && g.url.is_none());
    assert_eq!(p.rules.len(), 2);
    assert_eq!(
        p.rules.get(0),
        Some("IP-CIDR,192.0.2.2/32,GLOBAL,no-resolve")
    );
    assert_eq!(p.rules.get(1), Some("MATCH,REJECT"));
    let general = p.general;
    assert_eq!(general.mode.as_str(), "rule");
    assert_eq!(
        [
            general.port,
            general.socks_port,
            general.redir_port,
            general.tproxy_port,
            general.mixed_port
        ],
        [0; 5]
    );
    assert!(
        !general.allow_lan && !general.geo_auto_update && general.external_controller.is_empty()
    );
    assert!(
        p.inbounds.listeners.is_empty()
            && p.inbounds.tunnels.is_empty()
            && p.inbounds.skipped.is_empty()
    );
    assert!(p.geo.geosite_url.is_empty() && p.geo.asn_url.is_empty() && p.geo.mmdb_url.is_empty());
}

#[test]
fn projection_keeps_only_the_endpoint_and_id_not_names_or_source_policies() {
    let expected = preview(SOURCE).unwrap();
    let node = SOURCE.split_once("proxy-groups:").unwrap().0;
    for variant in [
        node.to_string(),
        format!("{node}proxy-groups: []\nrules: []\n"),
        format!("{node}rules: ['MATCH,DIRECT', 'arbitrary text']\n"),
        format!(
            "\u{feff}{node}rules:\n{}",
            "  - arbitrary text\n".repeat(4096)
        ),
        SOURCE
            .replace("Remote", "远端🌐")
            .replace("Original", "原组"),
        SOURCE.replace("    alterId: 0\n", ""),
        SOURCE.replace(
            "tls: true",
            "tls: true\n    udp: false\n    skip-cert-verify: false",
        ),
    ] {
        assert_eq!(preview(&variant).unwrap(), expected);
    }
    let other = SOURCE
        .replace("192.0.2.1", "198.51.100.17")
        .replace("443", "65535")
        .replace("aabbccddeeff", "1234ABCDEFAB");
    let yaml = preview(&other).unwrap();
    assert!(
        yaml.contains("198.51.100.17") && yaml.contains("65535") && yaml.contains("1234abcdefab")
    );
}

#[test]
fn rejects_untyped_fields_and_transport_or_tls_fallbacks() {
    for (from, to) in [
        ("vmess", "ss"),
        ("tcp", "ws"),
        ("tcp", "typo"),
        ("    network: tcp\n", ""),
        ("auto", "none"),
        ("tls: true", "tls: false"),
        ("tls: true", "tls: 'true'"),
        ("    tls: true\n", ""),
        ("443", "0"),
        ("443", "-1"),
        ("443", "65536"),
        ("443", "'443'"),
        ("443", "443.5"),
        ("alterId: 0", "alterId: '0'"),
        ("alterId: 0", "alterId: 1"),
        ("Remote", "DIRECT"),
        ("Remote", "' padded '"),
        ("Remote", "true"),
        ("Remote", "\"A\\nB\""),
        ("aabbccddeeff", "bad"),
        (
            "00112233-4455-4677-8899-aabbccddeeff",
            "00000000-0000-0000-0000-000000000000",
        ),
        (
            "00112233-4455-4677-8899-aabbccddeeff",
            "00112233445546778899aabbccddeeff",
        ),
    ] {
        assert_eq!(
            preview(&SOURCE.replace(from, to)),
            Err(Reason::Node),
            "{from} -> {to}"
        );
    }
    for extra in [
        "skip-cert-verify: true",
        "skip-cert-verify: 'false'",
        "udp: true",
        "udp: 0",
        "smux: {}",
        "dialer-proxy: DIRECT",
        "servername: host.invalid",
        "interface-name: eth0",
        "unknown: false",
    ] {
        let variant = SOURCE.replace("tls: true", &format!("tls: true\n    {extra}"));
        assert_eq!(preview(&variant), Err(Reason::Node), "{extra}");
    }
    let extra = SOURCE.replace(
        "proxy-groups:",
        "  - {name: Second, type: ss}\nproxy-groups:",
    );
    assert_eq!(preview(&extra), Err(Reason::Node));
}

#[test]
fn rejects_non_ipv4_local_and_test_target_endpoints() {
    for host in [
        "host.invalid",
        "'::1'",
        "'127.1'",
        "0.0.0.0",
        "0.1.2.3",
        "10.0.0.1",
        "127.0.0.1",
        "169.254.169.254",
        "172.16.0.1",
        "192.168.1.1",
        "192.0.2.2",
        "224.1.1.1",
        "240.0.0.1",
        "255.255.255.255",
    ] {
        assert_eq!(
            preview(&SOURCE.replace("192.0.2.1", host)),
            Err(Reason::Node),
            "{host}"
        );
    }
}

#[test]
fn rejects_side_effects_non_string_rules_and_unsupported_selectors() {
    for extra in [
        "external-controller: '127.0.0.1:9090'",
        "script: {}",
        "listeners: []",
        "proxy-providers: {}",
        "rule-providers: {}",
        "tun: {}",
        "allow-lan: true",
        "geox-url: {}",
        "mixed-port: 8080",
        "dns: {}",
        "profile: {}",
        "path: ./local",
        "unknown: null",
    ] {
        assert_eq!(
            preview(&format!("{SOURCE}{extra}")),
            Err(Reason::Scope),
            "{extra}"
        );
    }
    for rule in ["true", "12"] {
        assert_eq!(
            preview(&SOURCE.replace("MATCH,DIRECT", rule)),
            Err(Reason::Scope)
        );
    }
    assert_eq!(
        preview(&SOURCE.replace("\n  - MATCH,DIRECT", " [true]")),
        Err(Reason::Scope)
    );
    for (from, to) in [
        ("[Remote]", "[Original]"),
        ("[Remote]", "[Other]"),
        ("[Remote]", "[]"),
        ("[Remote]", "[Remote, DIRECT]"),
        ("[Remote]", "Remote"),
        ("Original", "GLOBAL"),
        ("select", "url-test"),
        ("select", "select, filter: x"),
        (
            "rules:",
            "  - {name: Extra, type: select, proxies: [Remote]}\nrules:",
        ),
    ] {
        assert_eq!(
            preview(&SOURCE.replace(from, to)),
            Err(Reason::Group),
            "{from} -> {to}"
        );
    }
}
