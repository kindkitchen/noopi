# Project-local commands. Requires just and Nushell.
set positional-arguments
set script-interpreter := ["nu"]

[private]
[script]
default:
    just --list

# Run lint, Rust, end-to-end, display and release-helper tests, and verify the source package.
[script]
check:
    nu release/check.nu

# Preview a SemVer bump; --apply commits/tags it, --release also publishes a GitHub Release.
[script]
version kind *args:
    def --wrapped main [...args] { nu release/version.nu ...$args }
