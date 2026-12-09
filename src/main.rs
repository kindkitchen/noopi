//! noopi: Pi with a `nushell` tool in the place of `bash`.
//!
//! This binary carries noopi's runtime, the files of `runtime/`. On each start it writes them
//! to `<agent dir>/noopi/runtime/<version>` where they are missing or differ, makes sure there
//! is a Nushell, and hands over to the launcher `noopi.nu`, which starts Pi. Every argument
//! goes to Pi unchanged; only a lone `--noopi-version` is noopi's own. See README.md.

use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{self, Command, ExitCode, Stdio};

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The Nushell that noopi is tested with. noopi installs it for itself when `nu` is not on PATH.
const NUSHELL: &str = "0.116.0";

/// The runtime: each file's path in the runtime directory, its content, and whether it runs.
const RUNTIME: &[(&str, &str, bool)] = &[
    ("noopi.nu", include_str!("../runtime/noopi.nu"), false),
    ("cli.mjs", include_str!("../runtime/cli.mjs"), false),
    (
        "extension.ts",
        include_str!("../runtime/extension.ts"),
        false,
    ),
    ("nushell/run", include_str!("../runtime/nushell/run"), true),
    (
        "nushell/config.nu",
        include_str!("../runtime/nushell/config.nu"),
        false,
    ),
];

fn main() -> ExitCode {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    if args.len() == 1 && args[0] == "--noopi-version" {
        println!("noopi {VERSION}");
        return ExitCode::SUCCESS;
    }
    match start(args) {
        Ok(code) => code,
        Err(message) => {
            eprintln!("noopi: {message}");
            ExitCode::FAILURE
        }
    }
}

/// Writes the runtime, finds Nushell, and runs the launcher with `args`.
fn start(args: Vec<OsString>) -> Result<ExitCode, String> {
    let home = env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from);
    let noopi = agent_dir(env::var_os("PI_CODING_AGENT_DIR"), home.as_deref())?.join("noopi");
    let runtime = noopi.join("runtime").join(VERSION);
    write_runtime(&runtime)
        .map_err(|error| format!("cannot write {}: {error}", runtime.display()))?;

    let path = env::var_os("PATH").unwrap_or_default();
    let mut launcher = match find_program(&path, "nu") {
        Some(nu) => Command::new(nu),
        None => {
            let nu = own_nushell(&noopi.join("nu"), &path)?;
            // Last on PATH, for the tool, `!` commands and `nu` in the agent's own commands.
            let mut dirs: Vec<PathBuf> = env::split_paths(&path).collect();
            dirs.extend(nu.parent().map(Path::to_path_buf));
            let mut command = Command::new(&nu);
            command.env(
                "PATH",
                env::join_paths(dirs).map_err(|error| error.to_string())?,
            );
            command
        }
    };
    launcher.arg("-n").arg(runtime.join("noopi.nu")).args(args);
    run(launcher)
}

/// Pi's agent directory: PI_CODING_AGENT_DIR with `~` expanded, else ~/.pi/agent.
fn agent_dir(variable: Option<OsString>, home: Option<&Path>) -> Result<PathBuf, String> {
    let home = || {
        home.map(Path::to_path_buf)
            .ok_or_else(|| "HOME is not set".to_string())
    };
    let Some(dir) = variable.filter(|dir| !dir.is_empty()) else {
        return Ok(home()?.join(".pi").join("agent"));
    };
    match dir.to_str() {
        Some("~") => home(),
        Some(text) if text.starts_with("~/") => Ok(home()?.join(&text[2..])),
        _ => Ok(PathBuf::from(dir)),
    }
}

/// Writes each runtime file that is missing or differs. It goes through a temporary file and a
/// rename, so that a noopi starting at the same time never reads half a file.
fn write_runtime(dir: &Path) -> io::Result<()> {
    for (name, content, runs) in RUNTIME {
        let file = dir.join(name);
        if fs::read(&file).is_ok_and(|current| current == content.as_bytes()) {
            continue;
        }
        let parent = file.parent().unwrap_or(dir);
        fs::create_dir_all(parent)?;
        let temporary = parent.join(format!(
            ".{}.{}",
            process::id(),
            file.file_name().unwrap_or_default().to_string_lossy()
        ));
        fs::write(&temporary, content)?;
        if *runs {
            make_runnable(&temporary)?;
        }
        fs::rename(&temporary, &file)?;
    }
    Ok(())
}

/// The first `name` program on `path`.
fn find_program(path: &OsStr, name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    env::split_paths(path)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(&file))
        .find(|candidate| runnable(candidate))
}

/// noopi's own Nushell, `<dir>/<version>/bin/nu`. When it is not there yet, Cargo installs it:
/// `cargo binstall` downloads it, else `cargo install` builds it, which takes some minutes.
fn own_nushell(dir: &Path, path: &OsStr) -> Result<PathBuf, String> {
    let root = dir.join(NUSHELL);
    let nu = root
        .join("bin")
        .join(format!("nu{}", env::consts::EXE_SUFFIX));
    if runnable(&nu) {
        return Ok(nu);
    }
    let missing = "Install Nushell (https://www.nushell.sh), then run noopi again.";
    let Some(cargo) = find_program(path, "cargo") else {
        return Err(format!(
            "Nushell (`nu`) is not on PATH, and neither is Cargo, which noopi installs it with. {missing}"
        ));
    };
    eprintln!(
        "noopi: Nushell (`nu`) is not on PATH: installing Nushell {NUSHELL} for noopi alone, once, into {}",
        root.display()
    );
    // What is there without a Nushell that runs is left of a broken installation.
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(dir).map_err(|error| format!("cannot create {}: {error}", dir.display()))?;
    let staging = dir.join(format!(".{NUSHELL}.{}", process::id()));
    let install = |subcommand: &[&str]| {
        let _ = fs::remove_dir_all(&staging);
        Command::new(&cargo)
            .args(subcommand)
            .args(["--no-track", "--version", NUSHELL, "--root"])
            .arg(&staging)
            .arg("nu")
            .stdin(Stdio::null())
            // Pi's JSON and RPC modes write to stdout: Cargo's progress goes to stderr.
            .stdout(io::stderr())
            .status()
            .is_ok_and(|status| status.success())
    };
    let installed = install(&["binstall", "--no-confirm"])
        || {
            eprintln!(
                "noopi: cargo binstall did not install Nushell: building it with cargo install, for some minutes"
            );
            install(&["install", "--locked"])
        };
    // A noopi started at the same time may have finished first; its copy stays.
    if !installed || fs::rename(&staging, &root).is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    if runnable(&nu) {
        Ok(nu)
    } else {
        Err(format!("could not install Nushell {NUSHELL}. {missing}"))
    }
}

#[cfg(unix)]
fn runnable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(file).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn runnable(file: &Path) -> bool {
    file.is_file()
}

#[cfg(unix)]
fn make_runnable(file: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(file, fs::Permissions::from_mode(0o755))
}

#[cfg(not(unix))]
fn make_runnable(_file: &Path) -> io::Result<()> {
    Ok(())
}

/// Becomes `command`, so that the process that started noopi waits for Pi itself.
#[cfg(unix)]
fn run(mut command: Command) -> Result<ExitCode, String> {
    use std::os::unix::process::CommandExt;
    let error = command.exec();
    Err(format!(
        "cannot start {}: {error}",
        command.get_program().to_string_lossy()
    ))
}

#[cfg(not(unix))]
fn run(mut command: Command) -> Result<ExitCode, String> {
    let status = command.status().map_err(|error| {
        format!(
            "cannot start {}: {error}",
            command.get_program().to_string_lossy()
        )
    })?;
    Ok(ExitCode::from(status.code().unwrap_or(1) as u8))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_dir_is_pis() {
        let home = Path::new("/home/me");
        let dir =
            |variable: Option<&str>| agent_dir(variable.map(OsString::from), Some(home)).unwrap();
        assert_eq!(dir(None), home.join(".pi/agent"));
        assert_eq!(dir(Some("")), home.join(".pi/agent"));
        assert_eq!(dir(Some("~")), home);
        assert_eq!(dir(Some("~/agent")), home.join("agent"));
        assert_eq!(dir(Some("/srv/agent")), PathBuf::from("/srv/agent"));
        assert!(agent_dir(None, None).is_err());
    }

    #[test]
    fn the_runtime_is_rewritten_where_it_differs() {
        let dir = env::temp_dir().join(format!("noopi-runtime-test-{}", process::id()));
        write_runtime(&dir).unwrap();
        fs::write(dir.join("cli.mjs"), "changed").unwrap();
        write_runtime(&dir).unwrap();
        for (name, content, runs) in RUNTIME {
            assert_eq!(fs::read_to_string(dir.join(name)).unwrap(), *content);
            assert_eq!(runnable(&dir.join(name)), *runs || cfg!(not(unix)));
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
