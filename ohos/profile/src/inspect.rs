use crate::inventory::{Page, Target};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use granit_parser::{ErrorKind, Event, Parser, ScalarStyle, StrInput};

pub(crate) const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_DEPTH: usize = 24;
const MAX_EVENTS: usize = 100_000;
const MAX_SCALAR_BYTES: usize = 64 * 1024;

#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct Counts {
    pub proxies: u32,
    pub groups: u32,
    pub rules: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Problem {
    Size,
    Encoding,
    Syntax,
    Unsupported,
    Duplicate,
    Limit,
}

#[derive(Clone, Copy)]
enum Role {
    Root,
    Proxies,
    Groups,
    Rules,
    Node,
    Group,
    Other,
}

struct Inspector<'a, 'p> {
    page: Option<&'p mut Page<'a>>,
    parser: Parser<'a, StrInput<'a>>,
    events: usize,
    names: HashMap<Cow<'a, str>, Option<Target>>,
    counts: Counts,
}

impl<'a> Inspector<'a, '_> {
    fn next(&mut self) -> Result<Event<'a>, Problem> {
        self.events += 1;
        if self.events > MAX_EVENTS {
            return Err(Problem::Limit);
        }
        let (event, _) = self
            .parser
            .next()
            .ok_or(Problem::Syntax)?
            .map_err(|error| match error.kind() {
                ErrorKind::RecursionLimitExceeded => Problem::Limit,
                ErrorKind::UnknownAnchor => Problem::Unsupported,
                _ => Problem::Syntax,
            })?;
        match &event {
            Event::Alias(_) => Err(Problem::Unsupported),
            Event::Scalar(_, _, anchor, tag)
            | Event::SequenceStart(_, anchor, tag)
            | Event::MappingStart(_, anchor, tag)
                if *anchor != 0 || tag.is_some() =>
            {
                Err(Problem::Unsupported)
            }
            Event::Scalar(value, ..) if value.len() > MAX_SCALAR_BYTES => Err(Problem::Limit),
            Event::Scalar(value, ..) if value.contains('\0') => Err(Problem::Encoding),
            _ => Ok(event),
        }
    }

    fn value(&mut self, event: Event<'a>, role: Role, depth: usize) -> Result<(), Problem> {
        match (event, role) {
            (Event::MappingStart(..) | Event::SequenceStart(..), _) if depth > MAX_DEPTH => {
                Err(Problem::Limit)
            }
            (Event::MappingStart(..), Role::Root | Role::Node | Role::Group | Role::Other) => {
                self.mapping(role, depth)
            }
            (
                Event::SequenceStart(..),
                Role::Proxies | Role::Groups | Role::Rules | Role::Other,
            ) => self.sequence(role, depth),
            (Event::Scalar(..), Role::Other) => Ok(()),
            _ => Err(Problem::Syntax),
        }
    }

    fn mapping(&mut self, role: Role, depth: usize) -> Result<(), Problem> {
        let mut keys = HashSet::new();
        let mut name = None;
        let mut kind = None;
        let mut members = Some(0);
        loop {
            let key = match self.next()? {
                Event::MappingEnd => break,
                Event::Scalar(value, ScalarStyle::Plain, ..) if value == "<<" => {
                    return Err(Problem::Unsupported);
                }
                Event::Scalar(value, ..) => value,
                _ => return Err(Problem::Unsupported),
            };
            if keys.contains(&key) {
                return Err(Problem::Duplicate);
            }
            let event = self.next()?;
            match (role, key.as_ref()) {
                (Role::Root, "proxies") => self.value(event, Role::Proxies, depth + 1)?,
                (Role::Root, "proxy-groups") => self.value(event, Role::Groups, depth + 1)?,
                (Role::Root, "rules") => self.value(event, Role::Rules, depth + 1)?,
                (Role::Node | Role::Group, "name") => name = Some(required(event)?),
                (Role::Node | Role::Group, "type") => kind = Some(required(event)?),
                (Role::Group, "proxies")
                    if self
                        .page
                        .as_ref()
                        .is_some_and(|page| page.counts_members(self.counts.groups + 1)) =>
                {
                    members = self.members(event, depth + 1)?;
                }
                _ => self.value(event, Role::Other, depth + 1)?,
            }
            keys.insert(key);
        }
        if matches!(role, Role::Node | Role::Group) {
            let kind = kind.ok_or(Problem::Syntax)?;
            let group = matches!(role, Role::Group);
            let count = if group {
                &mut self.counts.groups
            } else {
                &mut self.counts.proxies
            };
            let target = self
                .page
                .as_mut()
                .and_then(|page| page.row(group, *count, &kind, members));
            if self
                .names
                .insert(name.ok_or(Problem::Syntax)?, target)
                .is_some()
            {
                return Err(Problem::Duplicate);
            }
            *count += 1;
        }
        Ok(())
    }

    fn members(&mut self, event: Event<'a>, depth: usize) -> Result<Option<u32>, Problem> {
        if !matches!(event, Event::SequenceStart(..)) || depth > MAX_DEPTH {
            self.value(event, Role::Other, depth)?;
            return Ok(None);
        }
        let mut count = Some(0);
        loop {
            match self.next()? {
                Event::SequenceEnd => return Ok(count),
                scalar @ Event::Scalar(..) => {
                    if let (Some(index), Ok(name)) = (count, required(scalar)) {
                        if let Some(page) = &mut self.page {
                            page.member(index, name);
                        }
                        count = Some(index + 1);
                    } else {
                        count = None;
                    }
                }
                item => {
                    self.value(item, Role::Other, depth + 1)?;
                    count = None;
                }
            }
        }
    }

    fn sequence(&mut self, role: Role, depth: usize) -> Result<(), Problem> {
        loop {
            let event = self.next()?;
            if matches!(event, Event::SequenceEnd) {
                return Ok(());
            }
            match role {
                Role::Proxies => self.value(event, Role::Node, depth + 1)?,
                Role::Groups => self.value(event, Role::Group, depth + 1)?,
                Role::Rules => {
                    required(event)?;
                    self.counts.rules += 1;
                }
                _ => self.value(event, Role::Other, depth + 1)?,
            }
        }
    }
}

fn required(event: Event<'_>) -> Result<Cow<'_, str>, Problem> {
    let Event::Scalar(value, style, ..) = event else {
        return Err(Problem::Syntax);
    };
    if value.trim().is_empty()
        || (matches!(style, ScalarStyle::Plain)
            && matches!(value.trim(), "~" | "null" | "Null" | "NULL"))
    {
        return Err(Problem::Syntax);
    }
    Ok(value)
}

pub(crate) fn inspect(bytes: &[u8]) -> Result<Counts, Problem> {
    checked(bytes).map(|(_, counts)| counts)
}

pub(crate) fn checked(bytes: &[u8]) -> Result<(&str, Counts), Problem> {
    project(bytes, None)
}

pub(crate) fn project<'a>(
    bytes: &'a [u8],
    page: Option<&mut Page<'a>>,
) -> Result<(&'a str, Counts), Problem> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(Problem::Size);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| Problem::Encoding)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.contains('\0') || text.contains('\u{feff}') {
        return Err(Problem::Encoding);
    }
    let options = granit_parser::options! {
        emit_comments: false,
        flow_nesting_limit: MAX_DEPTH,
        block_nesting_limit: MAX_DEPTH,
    };
    let mut reader = Inspector {
        page,
        parser: Parser::new_from_str_with_options(text, options),
        events: 0,
        names: HashMap::new(),
        counts: Counts::default(),
    };
    if !matches!(reader.next()?, Event::StreamStart)
        || !matches!(reader.next()?, Event::DocumentStart(..))
    {
        return Err(Problem::Syntax);
    }
    let root = reader.next()?;
    reader.value(root, Role::Root, 1)?;
    if !matches!(reader.next()?, Event::DocumentEnd) || reader.counts.proxies == 0 {
        return Err(Problem::Syntax);
    }
    if !matches!(reader.next()?, Event::StreamEnd) {
        return Err(Problem::Unsupported);
    }
    if let Some(page) = reader.page {
        page.finish(reader.counts.proxies, reader.counts.groups, &reader.names);
    }
    Ok((text, reader.counts))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "proxies:\n  - {name: n1, type: ss}\n";

    #[test]
    fn accepts_minimal_config_and_ignores_other_fields() {
        let yaml = "proxies:\n  - {name: n1, type: ss}\nexternal-controller: 0.0.0.0:9090\nscript: [one, {two: three}]\n";
        assert_eq!(
            inspect(yaml.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
    }

    #[test]
    fn counts_inline_sections_and_allows_optional_absence() {
        let yaml = "proxies:\n  - {name: n1, type: ss, extra: {nested: [1, 2]}}\n  - name: n2\n    type: vmess\nproxy-groups:\n  - name: g1\n    type: select\n    proxies: [n1, n2]\nrules:\n  - MATCH,DIRECT\n  - 123\ntun: {enable: true}\nproxy-providers: {ignored: {type: file}}\n";
        assert_eq!(
            inspect(yaml.as_bytes()),
            Ok(Counts {
                proxies: 2,
                groups: 1,
                rules: 2,
            })
        );
        assert_eq!(
            inspect(ONE.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
    }

    #[test]
    fn accepts_empty_optional_sections() {
        let with_empty_rules = format!("{ONE}rules: []\n");
        assert_eq!(
            inspect(with_empty_rules.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
        let with_empty_groups = format!("{ONE}proxy-groups: []\n");
        assert_eq!(
            inspect(with_empty_groups.as_bytes()),
            inspect(ONE.as_bytes())
        );
    }

    #[test]
    fn enforces_proxy_list_and_node_shape() {
        for yaml in [
            "{}",
            "proxies: []",
            "proxies: null",
            "proxies: {name: n1, type: ss}",
            "proxies:\n  - scalar\n",
            "proxies:\n  - [name, type]\n",
            "proxies:\n  -\n",
            "proxies:\n  - {}\n",
            "proxies:\n  - {name: n1}\n",
            "proxies:\n  - {type: ss}\n",
            "proxies:\n  - {name: \"\", type: ss}\n",
            "proxies:\n  - {name: \"   \", type: ss}\n",
            "proxies:\n  - {name: null, type: ss}\n",
            "proxies:\n  - {name: ~, type: ss}\n",
            "proxies:\n  - name:\n    type: ss\n",
            "proxies:\n  - {name: [n1], type: ss}\n",
            "proxies:\n  - {name: n1, type: {kind: ss}}\n",
        ] {
            assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Syntax), "{yaml}");
        }
    }

    #[test]
    fn enforces_group_shape_and_global_name_uniqueness() {
        for yaml in [
            "proxies:\n  - {name: n1, type: ss}\nproxy-groups:\n  - {name: g1}\n",
            "proxies:\n  - {name: n1, type: ss}\nproxy-groups:\n  - {type: select}\n",
            "proxies:\n  - {name: n1, type: ss}\nproxy-groups:\n  - {name: \"\", type: select}\n",
            "proxies:\n  - {name: n1, type: ss}\nproxy-groups:\n  - [g1, select]\n",
        ] {
            assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Syntax), "{yaml}");
        }
        let duplicate_proxy =
            "proxies:\n  - {name: same, type: ss}\n  - {name: \"same\", type: vmess}\n";
        assert_eq!(inspect(duplicate_proxy.as_bytes()), Err(Problem::Duplicate));
        let duplicate_group = "proxies:\n  - {name: n1, type: ss}\nproxy-groups:\n  - {name: g, type: select}\n  - {name: g, type: select}\n";
        assert_eq!(inspect(duplicate_group.as_bytes()), Err(Problem::Duplicate));
        let cross_duplicate =
            "proxies:\n  - {name: same, type: ss}\nproxy-groups:\n  - {name: same, type: select}\n";
        assert_eq!(inspect(cross_duplicate.as_bytes()), Err(Problem::Duplicate));
    }

    #[test]
    fn enforces_rules_shape_and_non_empty_scalars() {
        for yaml in [
            "proxies:\n  - {name: n1, type: ss}\nrules: nope\n",
            "proxies:\n  - {name: n1, type: ss}\nrules: {a: b}\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - [MATCH, DIRECT]\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - {MATCH: DIRECT}\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  -\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - null\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - \"\"\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - \"   \"\n",
            "proxies:\n  - {name: n1, type: ss}\nrules:\n  - ~\n",
        ] {
            assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Syntax), "{yaml}");
        }
    }

    #[test]
    fn compares_decoded_key_text_without_implicit_scalar_coercion() {
        let distinct = format!("{ONE}meta: {{1: x, 01: y, true: a, True: b}}\n");
        assert!(inspect(distinct.as_bytes()).is_ok());
        let duplicate = format!("{ONE}meta: {{1: x, \"\\x31\": y}}\n");
        assert_eq!(inspect(duplicate.as_bytes()), Err(Problem::Duplicate));
    }

    #[test]
    fn rejects_duplicate_keys_at_any_level() {
        let root_duplicate = "other: one\nother: two\nproxies:\n  - {name: n1, type: ss}\n";
        assert_eq!(inspect(root_duplicate.as_bytes()), Err(Problem::Duplicate));
        let nested_duplicate = "other: {x: 1, \"x\": 2}\nproxies:\n  - {name: n1, type: ss}\n";
        assert_eq!(
            inspect(nested_duplicate.as_bytes()),
            Err(Problem::Duplicate)
        );
        let node_duplicate = "proxies:\n  - {name: first, name: second, type: ss}\n";
        assert_eq!(inspect(node_duplicate.as_bytes()), Err(Problem::Duplicate));
        let section_duplicate =
            "proxies: [{name: n1, type: ss}]\nproxies: [{name: n2, type: ss}]\n";
        assert_eq!(
            inspect(section_duplicate.as_bytes()),
            Err(Problem::Duplicate)
        );
    }

    #[test]
    fn rejects_anchors_aliases_tags_and_merge_keys_everywhere() {
        for yaml in [
            "base: &a {x: 1}\nproxies:\n  - {name: n1, type: ss}\n",
            "base: {x: 1}\ncopy: *base\nproxies:\n  - {name: n1, type: ss}\n",
            "proxies: !!seq\n  - {name: n1, type: ss}\n",
            "other: !!str value\nproxies:\n  - {name: n1, type: ss}\n",
            "other: !custom {x: 1}\nproxies:\n  - {name: n1, type: ss}\n",
            "other:\n  <<: {x: 1}\nproxies:\n  - {name: n1, type: ss}\n",
            "proxies:\n  - &node {name: n1, type: ss}\n",
        ] {
            assert_eq!(
                inspect(yaml.as_bytes()),
                Err(Problem::Unsupported),
                "{yaml}"
            );
        }
        let quoted_key = "other: {'<<': 1}\nproxies:\n  - {name: n1, type: ss}\n";
        assert_eq!(
            inspect(quoted_key.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
    }

    #[test]
    fn rejects_composite_keys_everywhere() {
        let yaml = "other:\n  ? [a, b]\n  : c\nproxies:\n  - {name: n1, type: ss}\n";
        assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Unsupported));
    }

    #[test]
    fn requires_one_document_with_mapping_root() {
        let multi = "proxies:\n  - {name: n1, type: ss}\n---\nother: value\n";
        assert_eq!(inspect(multi.as_bytes()), Err(Problem::Unsupported));
        for yaml in [
            "- item\n",
            "scalar\n",
            "# comment only\n",
            "---\n",
            "proxies: [{name: n1, type: ss}\n",
        ] {
            assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Syntax), "{yaml}");
        }
    }

    #[test]
    fn checks_size_encoding_bom_and_nul() {
        assert_eq!(inspect(b""), Err(Problem::Size));
        let too_big = vec![b' '; MAX_BYTES + 1];
        assert_eq!(inspect(&too_big), Err(Problem::Size));
        assert_eq!(inspect(&[0xff]), Err(Problem::Encoding));

        let mut null = ONE.as_bytes().to_vec();
        null.push(0);
        assert_eq!(inspect(&null), Err(Problem::Encoding));

        let mut one_bom = vec![0xef, 0xbb, 0xbf];
        one_bom.extend_from_slice(ONE.as_bytes());
        assert_eq!(
            inspect(&one_bom),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );

        let mut two_boms = vec![0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf];
        two_boms.extend_from_slice(ONE.as_bytes());
        assert_eq!(inspect(&two_boms), Err(Problem::Encoding));

        let mut inner_bom = ONE.as_bytes().to_vec();
        inner_bom.extend_from_slice(&[0xef, 0xbb, 0xbf]);
        assert_eq!(inspect(&inner_bom), Err(Problem::Encoding));
    }

    #[test]
    fn enforces_flow_nesting_depth_twenty_four() {
        fn with_depth(levels: usize) -> String {
            let mut yaml = String::from("proxies: [{name: n1, type: ss}]\nignored: ");
            yaml.push_str(&"[".repeat(levels));
            yaml.push('0');
            yaml.push_str(&"]".repeat(levels));
            yaml.push('\n');
            yaml
        }

        assert_eq!(
            inspect(with_depth(23).as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
        assert_eq!(inspect(with_depth(24).as_bytes()), Err(Problem::Limit));
    }

    #[test]
    fn enforces_scalar_size_limit() {
        let mut exact = String::from("proxies: [{name: n1, type: ss}]\nignored: \"");
        exact.push_str(&"x".repeat(MAX_SCALAR_BYTES));
        exact.push_str("\"\n");
        assert_eq!(
            inspect(exact.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );

        let mut oversized = String::from("proxies: [{name: n1, type: ss}]\nignored: \"");
        oversized.push_str(&"x".repeat(MAX_SCALAR_BYTES + 1));
        oversized.push_str("\"\n");
        assert_eq!(inspect(oversized.as_bytes()), Err(Problem::Limit));
    }

    #[test]
    fn enforces_event_limit() {
        let mut yaml = String::from("proxies: [{name: n1, type: ss}]\nignored: [");
        for index in 0..100_000usize {
            if index != 0 {
                yaml.push(',');
            }
            yaml.push('0');
        }
        yaml.push_str("]\n");
        assert_eq!(inspect(yaml.as_bytes()), Err(Problem::Limit));
    }

    #[test]
    fn enforces_block_nesting_depth_twenty_four() {
        fn with_depth(levels: usize) -> String {
            let mut yaml = String::from("proxies: [{name: n1, type: ss}]\nignored:\n  ");
            yaml.push_str(&"- ".repeat(levels));
            yaml.push_str("0\n");
            yaml
        }

        assert_eq!(
            inspect(with_depth(23).as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
        assert_eq!(inspect(with_depth(24).as_bytes()), Err(Problem::Limit));
    }
    #[test]
    fn accepts_explicit_single_document_comments_and_flow_entries() {
        let yaml = "%YAML 1.2\n---\nproxies:\n  - {name: n1, type: ss} # node\nignored: [a: b, {c: d}]\n...\n";
        assert_eq!(
            inspect(yaml.as_bytes()),
            Ok(Counts {
                proxies: 1,
                groups: 0,
                rules: 0,
            })
        );
    }
    #[test]
    fn malformed_ignored_fields_are_still_checked() {
        let duplicate = "ignored: {a: 1, a: 2}\nproxies:\n  - {name: n1, type: ss}\n";
        assert_eq!(inspect(duplicate.as_bytes()), Err(Problem::Duplicate));
        let deep = format!(
            "{ONE}ignored: {}0{}\n",
            "[".repeat(MAX_DEPTH),
            "]".repeat(MAX_DEPTH)
        );
        assert_eq!(inspect(deep.as_bytes()), Err(Problem::Limit));
        let tagged = format!("{ONE}ignored: !!str value\n");
        assert_eq!(inspect(tagged.as_bytes()), Err(Problem::Unsupported));
    }
}
