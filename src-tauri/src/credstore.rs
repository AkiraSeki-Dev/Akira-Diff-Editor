//! Windows Credential Manager access (WinAPI, local persistence).
//!
//! Direct WinAPI is used instead of the `keyring` crate: keyring hardcodes
//! `CRED_PERSIST_ENTERPRISE` on Windows, which silently fails to persist on
//! machines without the enterprise credential store (the write reports Ok,
//! the entry is never stored). `CRED_PERSIST_SESSION` is the WinAPI
//! `CRED_PERSIST_LOCAL` (1) — the user-local store, visible in the
//! Credential Manager UI / `cmdkey`.
//!
//! `CredReadW`/`CredDeleteW` match by *target name only*, so every secret
//! gets its own target — `akira-github-desktop` for the AI key (historical),
//! `akira-github-desktop/jiracloud` for the Jira pair. Blobs are plain
//! UTF-8; the caller decides their format.

use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_NOT_FOUND, HLOCAL, LocalFree};
use windows::Win32::Security::Credentials::{
    CredDeleteW, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_SESSION, CRED_TYPE_GENERIC,
};

fn w(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn set(target: &str, blob: &str) -> Result<(), String> {
    let mut t = w(target);
    let mut user = w("akira");
    let mut data: Vec<u8> = blob.bytes().collect();
    unsafe {
        let cred = CREDENTIALW {
            Flags: Default::default(),
            Type: CRED_TYPE_GENERIC,
            TargetName: windows::core::PWSTR(t.as_mut_ptr()),
            Comment: windows::core::PWSTR::null(),
            LastWritten: Default::default(),
            CredentialBlobSize: data.len() as u32,
            CredentialBlob: data.as_mut_ptr(),
            Persist: CRED_PERSIST_SESSION,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: windows::core::PWSTR::null(),
            UserName: windows::core::PWSTR(user.as_mut_ptr()),
        };
        CredWriteW(&cred, 0).map_err(|e| format!("Credential Manager: {e}"))?;
    }
    Ok(())
}

pub(crate) fn get(target: &str) -> Result<String, String> {
    let t = w(target);
    unsafe {
        let mut ptr: *mut CREDENTIALW = std::ptr::null_mut();
        CredReadW(PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None, &mut ptr)
            .map_err(|e| format!("Credential Manager: {e}"))?;
        let cred = &*ptr;
        let blob = String::from_utf8_lossy(std::slice::from_raw_parts(
            cred.CredentialBlob as *const u8,
            cred.CredentialBlobSize as usize,
        ))
        .to_string();
        LocalFree(Some(HLOCAL(ptr as *mut _)));
        Ok(blob)
    }
}

pub(crate) fn del(target: &str) -> Result<(), String> {
    let t = w(target);
    match unsafe { CredDeleteW(PCWSTR(t.as_ptr()), CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(e) if e.code() == ERROR_NOT_FOUND.into() => Ok(()),
        Err(e) => Err(format!("Credential Manager: {e}")),
    }
}
