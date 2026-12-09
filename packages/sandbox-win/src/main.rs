//! anvil-sandbox: runs one command with a write-restricted token inside a Job Object.
//!
//!   anvil-sandbox.exe [--root DIR]... -- PROGRAM [ARGS]...
//!
//! Reads are unrestricted. Writes need the normal access check AND a second check against the restricting
//! SIDs: the sandbox SID (granted Modify on each --root, once, with inheritance), Everyone (devices such as
//! NUL) and the logon SID (console and desktop objects). So the command can write inside the roots only.
//! No --root means read-only. The Job Object kills everything the command started when it ends or the
//! helper is killed. Exit code: the command's, or 125 if the sandbox itself failed.
#![cfg(windows)]

use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::{env, mem, ptr};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Authorization::*;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::System::Console::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::*;

/// Fixed so the ACE added to a root is recognised on later runs. S-1-9 is the resource-manager authority.
const SANDBOX_SID: &str = "S-1-9-1095650892-1397967428";
const MODIFY: u32 = 0x0013_01BF; // read, write, execute, delete: the "Modify" permission
const GENERIC_ALL: u32 = 0x1000_0000;
const OI_CI: u8 = 0x3; // OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
const INHERIT_ONLY: u8 = 0x8;
const LOGON_ID: u32 = 0xC000_0000; // SE_GROUP_LOGON_ID

fn main() {
    std::process::exit(match run() {
        Ok(code) => code as i32,
        Err(e) => {
            eprintln!("anvil-sandbox: {e}");
            125
        }
    });
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

fn last_error(what: &str) -> String {
    format!("{what} failed (error {})", unsafe { GetLastError() })
}

fn run() -> Result<u32, String> {
    let mut args = env::args_os().skip(1);
    let mut roots = Vec::new();
    let mut command = Vec::new();
    while let Some(a) = args.next() {
        match a.to_str() {
            Some("--root") => roots.push(args.next().ok_or("--root needs a directory")?),
            Some("--") => {
                command.extend(args.by_ref());
                break;
            }
            _ => return Err(format!("unexpected argument {a:?}; usage: anvil-sandbox [--root DIR]... -- PROGRAM [ARGS]...")),
        }
    }
    if command.is_empty() {
        return Err("no command after --".into());
    }

    unsafe {
        let sandbox = sid(SANDBOX_SID)?;
        for r in &roots {
            grant(r, sandbox)?;
        }
        let token = restricted_token(sandbox)?;
        spawn_in_job(token, &command)
    }
}

unsafe fn sid(s: &str) -> Result<PSID, String> {
    let mut p: PSID = ptr::null_mut();
    if ConvertStringSidToSidW(wide(OsStr::new(s)).as_ptr(), &mut p) == 0 {
        return Err(last_error("ConvertStringSidToSid"));
    }
    Ok(p)
}

/// Give the sandbox SID Modify on `dir`, inherited by everything below. Skipped when an ACE already covers it,
/// because setting a DACL rewrites the whole tree (slow the first time on a big project).
unsafe fn grant(dir: &OsStr, sandbox: PSID) -> Result<(), String> {
    let path = wide(dir);
    let mut dacl: *mut ACL = ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = ptr::null_mut();
    let e = GetNamedSecurityInfoW(path.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
        ptr::null_mut(), ptr::null_mut(), &mut dacl, ptr::null_mut(), &mut sd);
    if e != 0 {
        return Err(format!("reading the permissions of {dir:?} failed (error {e})"));
    }
    if !dacl.is_null() {
        for i in 0..(*dacl).AceCount as u32 {
            let mut ace: *mut c_void = ptr::null_mut();
            if GetAce(dacl, i, &mut ace) == 0 {
                continue;
            }
            let a = &*(ace as *const ACCESS_ALLOWED_ACE);
            if a.Header.AceType == 0 // ACCESS_ALLOWED_ACE_TYPE
                && a.Mask & MODIFY == MODIFY
                && a.Header.AceFlags & OI_CI == OI_CI
                && a.Header.AceFlags & INHERIT_ONLY == 0
                && EqualSid(&a.SidStart as *const u32 as PSID, sandbox) != 0
            {
                return Ok(());
            }
        }
    }
    let mut ea: EXPLICIT_ACCESS_W = mem::zeroed();
    ea.grfAccessPermissions = MODIFY;
    ea.grfAccessMode = GRANT_ACCESS;
    ea.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
    ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    ea.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
    ea.Trustee.ptstrName = sandbox as _;
    let mut new_dacl: *mut ACL = ptr::null_mut();
    let e = SetEntriesInAclW(1, &ea, dacl, &mut new_dacl);
    if e != 0 {
        return Err(format!("SetEntriesInAcl failed (error {e})"));
    }
    let e = SetNamedSecurityInfoW(path.as_ptr() as _, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
        ptr::null_mut(), ptr::null_mut(), new_dacl, ptr::null());
    if e != 0 {
        return Err(format!("giving the sandbox write access to {dir:?} failed (error {e})"));
    }
    Ok(())
}

unsafe fn token_info(token: HANDLE, class: TOKEN_INFORMATION_CLASS) -> Result<Vec<u8>, String> {
    let mut len = 0u32;
    GetTokenInformation(token, class, ptr::null_mut(), 0, &mut len);
    let mut buf = vec![0u8; len as usize];
    if GetTokenInformation(token, class, buf.as_mut_ptr() as _, len, &mut len) == 0 {
        return Err(last_error("GetTokenInformation"));
    }
    Ok(buf)
}

unsafe fn restricted_token(sandbox: PSID) -> Result<HANDLE, String> {
    let mut me: HANDLE = ptr::null_mut();
    let access = TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT;
    if OpenProcessToken(GetCurrentProcess(), access, &mut me) == 0 {
        return Err(last_error("OpenProcessToken"));
    }
    let user_buf = token_info(me, TokenUser)?;
    let user = (*(user_buf.as_ptr() as *const TOKEN_USER)).User.Sid;
    let groups_buf = token_info(me, TokenGroups)?;
    let groups = &*(groups_buf.as_ptr() as *const TOKEN_GROUPS);
    let logon = std::slice::from_raw_parts(groups.Groups.as_ptr(), groups.GroupCount as usize)
        .iter()
        .find(|g| g.Attributes & LOGON_ID == LOGON_ID)
        .map(|g| g.Sid);
    let everyone = sid("S-1-1-0")?;

    let mut restrict = vec![
        SID_AND_ATTRIBUTES { Sid: sandbox, Attributes: 0 },
        SID_AND_ATTRIBUTES { Sid: everyone, Attributes: 0 },
    ];
    restrict.extend(logon.map(|s| SID_AND_ATTRIBUTES { Sid: s, Attributes: 0 }));
    let mut token: HANDLE = ptr::null_mut();
    if CreateRestrictedToken(me, DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED, 0, ptr::null(), 0, ptr::null(),
        restrict.len() as u32, restrict.as_ptr(), &mut token) == 0
    {
        return Err(last_error("CreateRestrictedToken"));
    }

    // Objects the command creates (its own process, threads, pipes) must stay writable by the restricting SIDs,
    // or tools fail to open themselves. The default DACL grants them, the user and SYSTEM full access.
    let system = sid("S-1-5-18")?;
    let mut entries: Vec<EXPLICIT_ACCESS_W> = [Some(user), Some(sandbox), logon, Some(system)]
        .into_iter()
        .flatten()
        .map(|s| {
            let mut ea: EXPLICIT_ACCESS_W = mem::zeroed();
            ea.grfAccessPermissions = GENERIC_ALL;
            ea.grfAccessMode = SET_ACCESS;
            ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
            ea.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
            ea.Trustee.ptstrName = s as _;
            ea
        })
        .collect();
    let mut dacl: *mut ACL = ptr::null_mut();
    let e = SetEntriesInAclW(entries.len() as u32, entries.as_mut_ptr(), ptr::null(), &mut dacl);
    if e != 0 {
        return Err(format!("SetEntriesInAcl failed (error {e})"));
    }
    let dd = TOKEN_DEFAULT_DACL { DefaultDacl: dacl };
    if SetTokenInformation(token, TokenDefaultDacl, &dd as *const _ as _, mem::size_of::<TOKEN_DEFAULT_DACL>() as u32) == 0 {
        return Err(last_error("SetTokenInformation(TokenDefaultDacl)"));
    }
    Ok(token)
}

/// Quote one argument the way CommandLineToArgvW and the MSVC runtime read it back.
fn quote(arg: &OsStr, out: &mut Vec<u16>) {
    let w: Vec<u16> = arg.encode_wide().collect();
    let special = |c: &u16| [b' ', b'\t', b'\n', b'\x0b', b'"'].iter().any(|&s| *c == s as u16);
    if !w.is_empty() && !w.iter().any(special) {
        out.extend(w);
        return;
    }
    out.push(b'"' as u16);
    let mut slashes = 0;
    for c in w {
        if c == b'\\' as u16 {
            slashes += 1;
            continue;
        }
        // Backslashes are literal unless they precede a quote; then each must be doubled.
        let n = if c == b'"' as u16 { slashes * 2 + 1 } else { slashes };
        out.extend(std::iter::repeat(b'\\' as u16).take(n));
        out.push(c);
        slashes = 0;
    }
    out.extend(std::iter::repeat(b'\\' as u16).take(slashes * 2));
    out.push(b'"' as u16);
}

unsafe fn spawn_in_job(token: HANDLE, command: &[std::ffi::OsString]) -> Result<u32, String> {
    let job = CreateJobObjectW(ptr::null(), ptr::null());
    if job.is_null() {
        return Err(last_error("CreateJobObject"));
    }
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    if SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as _,
        mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) == 0
    {
        return Err(last_error("SetInformationJobObject"));
    }

    let mut line = Vec::new();
    for (i, a) in command.iter().enumerate() {
        if i > 0 {
            line.push(b' ' as u16);
        }
        quote(a, &mut line);
    }
    line.push(0);

    // The command writes straight to the pipes the helper was given.
    let mut si: STARTUPINFOW = mem::zeroed();
    si.cb = mem::size_of::<STARTUPINFOW>() as u32;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    for h in [si.hStdInput, si.hStdOutput, si.hStdError] {
        SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT); // fails harmlessly on a null handle
    }
    let mut pi: PROCESS_INFORMATION = mem::zeroed();
    if CreateProcessAsUserW(token, ptr::null(), line.as_mut_ptr(), ptr::null(), ptr::null(), 1,
        CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, ptr::null(), ptr::null(), &si, &mut pi) == 0
    {
        let e = GetLastError();
        return Err(if e == ERROR_FILE_NOT_FOUND {
            format!("{:?} not found", command[0])
        } else {
            format!("starting {:?} failed (error {e})", command[0])
        });
    }
    if AssignProcessToJobObject(job, pi.hProcess) == 0 {
        let e = last_error("AssignProcessToJobObject");
        TerminateProcess(pi.hProcess, 125);
        return Err(e);
    }
    ResumeThread(pi.hThread);
    WaitForSingleObject(pi.hProcess, INFINITE);
    let mut code = 0u32;
    GetExitCodeProcess(pi.hProcess, &mut code);
    Ok(code) // the job handle closes on exit and kills anything the command left running
}

#[cfg(test)]
mod tests {
    use super::quote;
    use std::ffi::OsStr;

    fn q(s: &str) -> String {
        let mut out = Vec::new();
        quote(OsStr::new(s), &mut out);
        String::from_utf16(&out).unwrap()
    }

    #[test]
    fn quoting() {
        assert_eq!(q("plain"), "plain");
        assert_eq!(q(""), "\"\"");
        assert_eq!(q("a b"), "\"a b\"");
        assert_eq!(q(r#"say "hi""#), r#""say \"hi\"""#);
        assert_eq!(q(r"C:\dir with space\"), r#""C:\dir with space\\""#);
        assert_eq!(q(r"C:\no\space"), r"C:\no\space");
    }
}
