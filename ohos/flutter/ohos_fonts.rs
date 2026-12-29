use std::ffi::{c_char, c_int, c_void, CStr};

#[link(name = "native_drawing")]
unsafe extern "C" {
    fn OH_Drawing_FontMgrCreate() -> *mut c_void;
    fn OH_Drawing_FontMgrDestroy(manager: *mut c_void);
    fn OH_Drawing_FontMgrGetFamilyCount(manager: *mut c_void) -> c_int;
    fn OH_Drawing_FontMgrGetFamilyName(manager: *mut c_void, index: c_int) -> *mut c_char;
    fn OH_Drawing_FontMgrDestroyFamilyName(name: *mut c_char);
}

pub fn families() -> Result<Vec<String>, String> {
    let mut families = Vec::new();
    // SAFETY: drawing_font_mgr.h gives the caller each name; copy it before releasing it and the manager.
    unsafe {
        let manager = OH_Drawing_FontMgrCreate();
        if manager.is_null() {
            return Err("Could not create the system font manager".into());
        }
        let count = OH_Drawing_FontMgrGetFamilyCount(manager);
        for index in 0..count {
            let name = OH_Drawing_FontMgrGetFamilyName(manager, index);
            if name.is_null() {
                continue;
            }
            if let Ok(family) = CStr::from_ptr(name).to_str() {
                if !family.trim().eq_ignore_ascii_case("notdef") {
                    families.push(family.to_owned());
                }
            }
            OH_Drawing_FontMgrDestroyFamilyName(name);
        }
        OH_Drawing_FontMgrDestroy(manager);
        if count < 0 {
            return Err("Could not enumerate system font families".into());
        }
    }
    Ok(families)
}
