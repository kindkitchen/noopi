use common.nu [checked root]

# Validate the binary, its runtime and exactly the source package users receive.
# The end-to-end tests need Node 22.19+, Nushell and Pi (`pi`) on PATH.
def main [] {
    cd $root
    checked cargo fmt --all -- --check
    checked cargo clippy --locked --all-targets -- -D warnings
    checked cargo test --locked
    # The end-to-end tests run the binary of this checkout, with its runtime built in.
    checked cargo build --locked
    let binary = $env.CARGO_TARGET_DIR? | default 'target' | path join debug noopi | path expand
    with-env {NOOPI_BIN: $binary} { checked node --test tests/noopi.test.ts }
    checked nu -n tests/display.nu
    checked nu release/test.nu
    let files = checked cargo package --list --locked --allow-dirty | lines
    if ($files | any {|file| ($file | path basename | str starts-with '.env') }) {
        error make --unspanned {msg: "refusing to package a dotenv file"}
    }
    # Version preparation changes only the two version files before this check.
    let verify = ($env.CARGO_TARGET_DIR? | default 'target' | path join 'source-check' | path expand)
    with-env {CARGO_TARGET_DIR: $verify} { checked cargo publish --dry-run --locked --allow-dirty }
}
