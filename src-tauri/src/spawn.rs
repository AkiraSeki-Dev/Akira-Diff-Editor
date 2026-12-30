use std::process::Command;

/// Build a `Command` for an external CLI (`git`, `svn`, diff tools) that,
/// on Windows, does not allocate a visible console window.
///
/// Without `CREATE_NO_WINDOW`, every spawn allocates a console, and when
/// Windows Terminal is the default host each one is rendered as a visible
/// terminal window. The app polls the status of every repo in the
/// background, so un-hidden spawns produced a flood of pop-up windows.
pub fn new_command(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}
