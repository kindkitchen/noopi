use common.nu [checked verify-tag root]

# Called only after all matching GitHub Release assets have been attached.
# A version that crates.io already has stays as it is, so a release can be run again.
def main [tag: string] {
    cd $root
    let package = verify-tag $tag
    let url = $"https://crates.io/api/v1/crates/($package.name)/($package.version)"
    if (http get --full --allow-errors $url | get status) == 200 {
        print $"crates.io already has ($package.name) ($package.version)."
        return
    }
    if ($env.CARGO_REGISTRY_TOKEN? | default '' | is-empty) {
        error make --unspanned {msg: 'configure the CARGO_REGISTRY_TOKEN repository secret'}
    }
    checked cargo publish --locked
}
