use crate::inspect::Counts;
use concord_config::builtin::is_builtin;
use concord_config::proxy::Transport;
use concord_config::yaml::{parse_document, parse_document_plain, write_map};
use concord_config::{Capabilities, Map, ProxyKind, ProxyParse, parse_proxy};
use serde_json::{Value, json};
use std::net::Ipv4Addr;
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reason {
    Scope,
    Node,
    Group,
}

const NODE: &str = "TEST-NODE";
const TARGET: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 2);

fn capabilities() -> Capabilities {
    Capabilities {
        proxy_types: vec!["vmess"],
        transports: vec![],
        rule_types: vec!["IP-CIDR", "MATCH"],
        ss_plugins: vec![],
        ech: false,
        smux: false,
    }
}

fn name(value: &Value) -> Option<&str> {
    value.get("name")?.as_str().filter(|s| {
        !s.is_empty() && s.trim() == *s && !s.chars().any(char::is_control) && !is_builtin(s)
    })
}

fn check_group(root: &Map, count: u32, node: &str) -> Result<(), Reason> {
    let groups = match root.get("proxy-groups") {
        None => &[][..],
        Some(Value::Array(groups)) => groups.as_slice(),
        _ => return Err(Reason::Group),
    };
    if groups.len() != count as usize {
        return Err(Reason::Group);
    }
    match groups {
        [] => Ok(()),
        [group]
            if group.as_object().is_some_and(|m| m.len() == 3)
                && name(group).is_some_and(|s| s != node)
                && group["type"] == "select"
                && group["proxies"] == json!([node]) =>
        {
            Ok(())
        }
        _ => Err(Reason::Group),
    }
}

fn endpoint(value: &Value) -> Option<Ipv4Addr> {
    let ip = value.as_str()?.parse::<Ipv4Addr>().ok()?;
    if ip == TARGET
        || ip.octets()[0] == 0
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.octets()[0] >= 240
    {
        return None;
    }
    Some(ip)
}

fn project(node: &Value) -> Option<Value> {
    const KEYS: &[&str] = &[
        "name",
        "type",
        "network",
        "server",
        "port",
        "uuid",
        "cipher",
        "alterId",
        "tls",
        "udp",
        "skip-cert-verify",
    ];
    let map = node.as_object()?;
    if map.keys().any(|key| !KEYS.contains(&key.as_str()))
        || node["type"] != "vmess"
        || node["network"] != "tcp"
        || node["cipher"] != "auto"
        || node["tls"] != true
        || map.get("alterId").is_some_and(|n| n.as_u64() != Some(0))
        || ["udp", "skip-cert-verify"]
            .iter()
            .any(|&key| map.get(key).is_some_and(|v| v != false))
    {
        return None;
    }
    let server = endpoint(&node["server"])?;
    let port = u16::try_from(node["port"].as_u64()?).ok()?;
    let id = node["uuid"].as_str()?;
    let uuid = Uuid::try_parse(id).ok()?;
    if port == 0 || id.len() != 36 || uuid.is_nil() {
        return None;
    }
    Some(json!({
        "name": NODE, "type": "vmess", "network": "tcp", "server": server.to_string(),
        "port": port, "uuid": uuid.to_string(), "cipher": "auto", "alterId": 0,
        "tls": true, "skip-cert-verify": false, "udp": false
    }))
}

fn render(node: Value) -> Result<String, Reason> {
    // Omitting GLOBAL lets Concord synthesize a selector that includes DIRECT.
    let output = json!({
        "mixed-port": 0, "allow-lan": false, "mode": "rule", "geo-auto-update": false,
        "profile": {"store-selected": false}, "dns": {"enable": false},
        "geox-url": {"mmdb": "", "asn": "", "geosite": ""},
        "proxies": [node],
        "proxy-groups": [{"name": "GLOBAL", "type": "select", "proxies": [NODE],
            "empty-fallback": "REJECT", "disable-udp": true}],
        "rules": [format!("IP-CIDR,{TARGET}/32,GLOBAL,no-resolve"), "MATCH,REJECT"]
    });
    let map = output.as_object().ok_or(Reason::Scope)?;
    let mut yaml = String::new();
    write_map(&mut yaml, map);
    let parsed = parse_document_plain(&yaml).map_err(|_| Reason::Scope)?;
    if parsed.root != *map {
        return Err(Reason::Scope);
    }
    let proxy = parsed.root["proxies"][0].as_object().ok_or(Reason::Node)?;
    let Ok(ProxyParse::Ok(def)) = parse_proxy(proxy, &capabilities()) else {
        return Err(Reason::Node);
    };
    if def.name != NODE
        || !def.ignored.is_empty()
        || def.common.udp
        || def.smux.is_some()
        || !matches!(def.kind, ProxyKind::Vmess(opts) if opts.transport == Transport::Tcp
            && opts.tls.enabled && !opts.tls.skip_cert_verify && opts.alter_id == 0
            && opts.cipher == "auto" && proxy["server"] == opts.server
            && proxy["port"] == opts.port && proxy["uuid"] == opts.uuid)
    {
        return Err(Reason::Node);
    }
    Ok(yaml)
}

pub(crate) fn derive(text: &str, counts: &Counts) -> Result<String, Reason> {
    if counts.proxies != 1 {
        return Err(Reason::Node);
    }
    if counts.groups > 1 {
        return Err(Reason::Group);
    }
    let doc = parse_document(text).map_err(|_| Reason::Scope)?;
    let rule_count = match (&doc.rules, doc.root.get("rules")) {
        (None, None) => 0,
        (Some(lines), None) => lines.len(),
        (None, Some(Value::Array(list))) if list.iter().all(Value::is_string) => list.len(),
        _ => return Err(Reason::Scope),
    };
    if doc.tagged
        || !doc.anchored.is_empty()
        || doc
            .root
            .keys()
            .any(|k| !matches!(k.as_str(), "proxies" | "proxy-groups" | "rules"))
        || rule_count != counts.rules as usize
    {
        return Err(Reason::Scope);
    }
    let nodes = doc
        .root
        .get("proxies")
        .and_then(Value::as_array)
        .ok_or(Reason::Node)?;
    let [node] = nodes.as_slice() else {
        return Err(Reason::Node);
    };
    check_group(&doc.root, counts.groups, name(node).ok_or(Reason::Node)?)?;
    render(project(node).ok_or(Reason::Node)?)
}

#[cfg(test)]
#[path = "candidate_tests.rs"]
mod tests;
