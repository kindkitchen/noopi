use common.nu [checked verify-tag root]

# Build and smoke-test a native target, then archive it as cargo binstall expects it.
def main [target: string, tag: string] {
    cd $root
    let package = verify-tag $tag
    checked cargo build --locked --release --target $target
    let binary = $root | path join target $target release noopi
    if (checked $binary --noopi-version) != $"noopi ($package.version)" {
        error make --unspanned {msg: 'built executable version does not match the release'}
    }
    let out = $root | path join target release-dist
    let stage = $out | path join $"stage-($target)"
    if ($stage | path exists) { rm --recursive --force $stage }
    mkdir $stage
    cp $binary LICENSE README.md $stage
    let archive = $out | path join $"($package.name)-($package.version)-($target).tar.gz"
    checked tar -czf $archive -C $stage noopi LICENSE README.md
    print $archive
}
