use super::Failure;
use unicode_segmentation::UnicodeSegmentation;
use zeroize::Zeroizing;

const UNITS: usize = 64;
pub(super) const BYTES: usize = 3 * UNITS;

fn valid(name: &str) -> bool {
    name.trim() == name
        && name.encode_utf16().count() <= UNITS
        && !name.contains(|c: char| c.is_control() || matches!(c, '/' | '\\' | '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
        && name.contains(|c: char| !c.is_whitespace() && !matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe00}'..='\u{fe0f}'))
}

pub(super) fn request(input: &[u8]) -> Result<(u32, Zeroizing<String>), Failure> {
    let (id, text) = input.split_first_chunk::<4>().ok_or(Failure::Name)?;
    let (units, tail) = text.as_chunks::<2>();
    if !tail.is_empty() || units.is_empty() || units.len() > UNITS {
        return Err(Failure::Name);
    }
    let mut name = Zeroizing::new(String::with_capacity(BYTES));
    for c in char::decode_utf16(units.iter().copied().map(u16::from_le_bytes)) {
        name.push(c.map_err(|_| Failure::Name)?);
    }
    if !valid(&name) {
        return Err(Failure::Name);
    }
    Ok((u32::from_le_bytes(*id), name))
}

pub(super) fn read(field: &[u8]) -> Result<Zeroizing<String>, Failure> {
    let text = std::str::from_utf8(field)
        .map_err(|_| Failure::Corrupt)?
        .trim_end_matches('\0');
    if !text.is_empty() && !valid(text) {
        return Err(Failure::Corrupt);
    }
    Ok(Zeroizing::new(text.to_owned()))
}

fn counter(name: &str) -> Option<(&str, u32)> {
    let (stem, number) = name.strip_suffix(')')?.rsplit_once('(')?;
    if number.len() > 9 || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((stem, number.parse().ok()?))
}

pub(super) fn unique(name: Zeroizing<String>, taken: impl Fn(&str) -> bool) -> Zeroizing<String> {
    if !taken(&name) {
        return name;
    }
    let (stem, mut index) = counter(&name).unwrap_or((&name, 0));
    loop {
        index += 1;
        let suffix = format!("({index})");
        let mut remaining = UNITS - suffix.len();
        let mut candidate = Zeroizing::new(String::with_capacity(BYTES));
        for cluster in stem.graphemes(true) {
            let Some(left) = remaining.checked_sub(cluster.encode_utf16().count()) else {
                break;
            };
            candidate.push_str(cluster);
            remaining = left;
        }
        candidate.push_str(&suffix);
        if !taken(&candidate) {
            return candidate;
        }
    }
}
