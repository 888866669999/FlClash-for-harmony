use concord_config::builtin;
use concord_config::group::GroupKind;
use concord_config::proxy::{T0_PROXY_TYPES, T1_PROXY_TYPES, T2_PROXY_TYPES};
use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt::Write;

const PAGE_SIZE: u32 = 12;

enum Section {
    Nodes,
    Groups,
    Members(u32),
}

pub(crate) struct Target {
    group: bool,
    id: u32,
    kind: &'static str,
}

fn token(group: bool, kind: &str) -> &'static str {
    if group {
        [
            GroupKind::Select,
            GroupKind::UrlTest,
            GroupKind::Fallback,
            GroupKind::LoadBalance,
            GroupKind::Smart,
        ]
        .into_iter()
        .map(GroupKind::as_str)
        .find(|token| *token == kind)
    } else {
        T0_PROXY_TYPES
            .iter()
            .chain(T1_PROXY_TYPES)
            .chain(T2_PROXY_TYPES)
            .copied()
            .find(|token| *token == kind)
    }
    .unwrap_or("other")
}

pub(crate) struct Page<'a> {
    section: Section,
    offset: u32,
    rows: String,
    members: Vec<Cow<'a, str>>,
    total: Option<u32>,
}

impl<'a> Page<'a> {
    pub fn request(op: &str, input: &[u8]) -> Option<(u32, Self)> {
        let (selected, tail) = input.split_at_checked(4)?;
        let selected = u32::from_le_bytes(selected.try_into().ok()?);
        let (offset, detail) = tail.split_at_checked(4)?;
        let offset = u32::from_le_bytes(offset.try_into().ok()?);
        if !offset.is_multiple_of(PAGE_SIZE) {
            return None;
        }
        let section = match op {
            "nodes" if detail.is_empty() => Section::Nodes,
            "groups" if detail.is_empty() => Section::Groups,
            "members" => Section::Members(u32::from_le_bytes(detail.try_into().ok()?)),
            _ => return None,
        };
        Some((
            selected,
            Self {
                section,
                offset,
                rows: String::new(),
                members: Vec::new(),
                total: None,
            },
        ))
    }

    fn includes(&self, index: u32) -> bool {
        index >= self.offset && index - self.offset < PAGE_SIZE
    }

    pub fn counts_members(&self, group: u32) -> bool {
        match self.section {
            Section::Nodes => false,
            Section::Groups => self.includes(group - 1),
            Section::Members(id) => group == id,
        }
    }

    pub fn member(&mut self, index: u32, name: Cow<'a, str>) {
        if matches!(self.section, Section::Members(_)) && self.includes(index) {
            self.members.push(name);
        }
    }

    pub fn row(
        &mut self,
        group: bool,
        index: u32,
        kind: &str,
        members: Option<u32>,
    ) -> Option<Target> {
        if let Section::Members(id) = self.section {
            if group && id == index + 1 {
                self.total = members;
            }
            return Some(Target {
                group,
                id: index + 1,
                kind: token(group, kind),
            });
        }
        if group == matches!(self.section, Section::Groups) && self.includes(index) {
            self.rows.push('\n');
            self.rows.push_str(token(group, kind));
            if group {
                match members {
                    Some(count) => write!(self.rows, ":{count}").unwrap(),
                    None => self.rows.push_str(":-"),
                }
            }
        }
        None
    }

    pub fn finish(
        &mut self,
        proxies: u32,
        groups: u32,
        names: &HashMap<Cow<'a, str>, Option<Target>>,
    ) {
        match self.section {
            Section::Nodes => self.total = Some(proxies),
            Section::Groups => self.total = Some(groups),
            Section::Members(_) => {
                for name in self.members.drain(..) {
                    if name == "GLOBAL" {
                        self.rows.push_str("\nmissing");
                    } else if let Some(known) = builtin::names().find(|builtin| *builtin == name) {
                        write!(self.rows, "\nbuiltin:{known}").unwrap();
                    } else if let Some(Some(target)) = names.get(&name) {
                        write!(
                            self.rows,
                            "\n{}:{}:{}",
                            if target.group { "group" } else { "node" },
                            target.id,
                            target.kind
                        )
                        .unwrap();
                    } else {
                        self.rows.push_str("\nmissing");
                    }
                }
            }
        }
    }

    pub fn response(self, revision: u32, selected: u32) -> Option<String> {
        let total = self.total?;
        if self.offset != 0 && self.offset >= total {
            return None;
        }
        let (section, suffix) = match self.section {
            Section::Nodes => ("nodes", String::new()),
            Section::Groups => ("groups", String::new()),
            Section::Members(id) => ("members", format!(":{id}")),
        };
        Some(format!(
            "{section}:{revision}:{selected}:{}:{total}{suffix}{}",
            self.offset, self.rows
        ))
    }
}
