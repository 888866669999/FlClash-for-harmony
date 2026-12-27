use super::*;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

#[derive(Default, PartialEq, Eq)]
pub(crate) enum Fault {
    #[default]
    None,
    Locked,
    BeforeUpdate,
    LostReply,
    LostReadback,
}

#[derive(Default)]
pub(crate) struct Service {
    pub record: Option<Record>,
    pub fault: Fault,
}

pub(crate) fn with<T>(dir: &Path, f: impl FnOnce(&mut Service) -> T) -> T {
    static SERVICES: LazyLock<Mutex<HashMap<PathBuf, Service>>> = LazyLock::new(Mutex::default);
    f(SERVICES.lock().unwrap().entry(dir.to_owned()).or_default())
}

pub(crate) fn read(dir: &Path) -> Result<Option<Record>, Failure> {
    with(dir, |s| {
        if s.fault == Fault::Locked {
            return Err(Failure::Vault);
        }
        Ok(s.record.clone())
    })
}

pub(crate) fn write(dir: &Path, record: &Record, create: bool) -> Result<(), Failure> {
    with(dir, |s| {
        if create == s.record.is_some()
            || s.fault == Fault::Locked
            || (!create && s.fault == Fault::BeforeUpdate)
        {
            return Err(Failure::Vault);
        }
        s.record = Some(record.clone());
        if !create {
            match s.fault {
                Fault::LostReply => return Err(Failure::Vault),
                Fault::LostReadback => s.fault = Fault::Locked,
                _ => {}
            }
        }
        Ok(())
    })
}
