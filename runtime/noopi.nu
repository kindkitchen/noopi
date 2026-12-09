# noopi's launcher: Pi with a `nushell` tool in the place of `bash`; `!` and `!!` commands
# run in Nushell too. The `noopi` binary writes it to <agent dir>/noopi/runtime/<version>
# and runs it as `nu -n noopi.nu ...args`. Every argument goes to Pi unchanged, --help
# included. See README.md for details and limits.
#
# Which Pi: the one that `pi` runs. That is the first `pi` on PATH that is Pi's managed
# launcher (<agent dir>/bin/pi, next to <agent dir>/install) or links into an npm package
# (…/node_modules/@earendil-works/pi-coding-agent), else the installer's ~/.pi/agent/install.
# For a managed installation it does what Pi's launcher does: it puts the installer's Node
# (pi-node) first on PATH and sets PI_MANAGED_INSTALL_ROOT, which `noopi update` needs. For
# npm, it unsets that variable, as `pi` has it unset.
#
# Pi needs a recent Node (`engines.node` of its package). A version manager's `node` can be
# older in a project that pins an old Node. noopi then starts with the first `node` on PATH
# that is new enough when asked from the home directory. PATH stays as it was, so the
# commands that noopi runs still get the project's Node. With no such `node`, noopi stops
# and says so.
def --wrapped main [...args] {
    let pi = (find-pi)
    if $pi.install == null {
        hide-env --ignore-errors PI_MANAGED_INSTALL_ROOT
    } else {
        let data_home = ($env.XDG_DATA_HOME? | default ($nu.home-dir | path join .local share))
        let pi_node = ($data_home | path join pi-node current bin)
        if ($pi_node | path join node | path exists) {
            $env.PATH = ($env.PATH | prepend $pi_node)
        }
        $env.PI_MANAGED_INSTALL_ROOT = $pi.install
    }
    let cli = ($env.CURRENT_FILE | path dirname | path join cli.mjs)
    exec (pick-node $pi.package) $cli $pi.package ...$args
}

# The Pi that `pi` runs: {package: its @earendil-works/pi-coding-agent directory, install: the
# managed installation it belongs to, or null}. Exits with a message when there is none.
def find-pi [] {
    for launcher in (which --all pi | where type == external | get path) {
        let file = ($launcher | path expand)
        let managed = (managed-pi ($file | path dirname | path dirname | path join install))
        if $managed != null { return $managed }
        let package = (pi-package-of $file)
        if $package != null { return {package: $package, install: null} }
    }
    let managed = (managed-pi ($nu.home-dir | path join .pi agent install))
    if $managed != null { return $managed }
    fail 'Pi is not installed: there is no `pi` on PATH, nor ~/.pi/agent/install. Install Pi (https://pi.dev), then run noopi again.'
}

# The current release of the managed installation `install`, checked as Pi's launcher checks
# it, or null when `install` is not one.
def managed-pi [install: path] {
    let version_file = ($install | path join current-version)
    if not ($version_file | path exists) { return null }
    let version = (open --raw $version_file | lines | append '' | first)
    if $version !~ '^[0-9A-Za-z._+-]+$' or $version in ['.' '..'] {
        fail $'managed Pi version file is invalid: ($version_file)'
    }
    let package = ($install | path join releases $version node_modules @earendil-works pi-coding-agent)
    if not ($package | path join package.json | path exists) { fail $'managed Pi release is missing: ($package)' }
    {package: $package, install: $install}
}

# The directory of the @earendil-works/pi-coding-agent package that has `file` as its bin, such
# as <package>/dist/bundle/cli.js, or null.
def pi-package-of [file: path] {
    mut dir = $file
    for _ in 1..4 {
        $dir = ($dir | path dirname)
        let manifest = ($dir | path join package.json)
        let name = (try { open $manifest | get name } catch { null })
        if $name == '@earendil-works/pi-coding-agent' { return $dir }
    }
    null
}

def fail [message: string] {
    print --stderr $'noopi: ($message)'
    exit 1
}

# "v22.19.0" or "22.19.0" as 22019000, so that versions compare as numbers.
def version-number []: string -> int {
    $in | parse --regex '(\d+)\.(\d+)\.(\d+)' | first | values | into int
    | reduce {|part, number| $number * 1000 + $part }
}

# The oldest Node that Pi's package runs on, like "22.19.0", from its `engines.node`. null when
# that is not a plain `>=x.y.z` or cannot be read: nothing is checked then.
def minimum-node [package: path] {
    try {
        open ($package | path join package.json)
        | get engines.node | parse --regex '^>=\s*(?<minimum>\d+\.\d+\.\d+)$' | get 0.minimum
    } catch { null }
}

# What to start Pi with: `node`, when the one that PATH gives in this directory is new enough
# for Pi, else the path of the first Node on PATH that is. Exits with a message when none is.
def pick-node [package: path] {
    let minimum = (minimum-node $package)
    if $minimum == null { return node }
    let enough = {|version| try { ($version | version-number) >= ($minimum | version-number) } catch { false } }
    let here = (try { ^node --version | complete | get stdout | str trim } catch { '' })
    if (do $enough $here) { return node }
    # A version manager's shim answers by directory: ask each `node` outside the project, and
    # take the binary that it resolves to there.
    for candidate in (which --all node | get path | uniq) {
        let found = (try {
            do { cd $nu.home-dir; ^$candidate --print 'process.versions.node + "\n" + process.execPath' }
            | complete | get stdout | lines
        } catch { [] })
        if ($found | length) == 2 and (do $enough $found.0) { return $found.1 }
    }
    let have = if ($here | is-empty) {
        'there is no `node` on PATH'
    } else {
        $'`node` is ($here) in this directory, and no other `node` on PATH is new enough'
    }
    fail $'Pi needs Node ($minimum) or newer, but ($have).'
}
