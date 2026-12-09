# noopi

`noopi` is [Pi](https://pi.dev), the coding agent, with a **`nushell` tool in
the place of the `bash` tool**. `!` and `!!` commands run in Nushell too. `pi`
stays exactly as it was.

noopi is not a fork, a patch or a copy of Pi. `noopi` runs the Pi that `pi`
runs, through Pi's own CLI entry point (`main`), and adds one extension.
Everything else is Pi's:

- Settings, credentials, models, packages, extensions, skills, prompts, themes
  and keybindings come from `~/.pi/agent`, shared with `pi`.
- Subcommands and flags are Pi's, all arguments passed through unchanged:
  `noopi update`, `noopi install <package>`, `noopi config`, `noopi --help`.
- `pi update` and `noopi update` update the same Pi, so noopi always runs the
  current Pi.

Only sessions are kept apart; see [Sessions](#sessions).

## Install

With [Pi](https://pi.dev) and Cargo installed:

```nu
cargo binstall noopi   # a prebuilt binary; `cargo install noopi` builds it instead
noopi
```

- **Pi**, installed by its installer or by npm: noopi runs the Pi that `pi`
  runs. See [Which Pi](#which-pi).
- **Nushell**: noopi uses the `nu` on `PATH`. Without one, its first start
  installs Nushell 0.116.0, the version noopi is tested with, for noopi alone:
  `cargo binstall nu`, or `cargo install nu` (some minutes) without
  cargo-binstall, into `~/.pi/agent/noopi/nu`. Pi gets it last on `PATH`;
  your shell does not.
- **Node** is Pi's; see [Node](#node).

Prebuilt binaries: macOS (Apple silicon, Intel) and Linux (x86_64, arm64;
static). On other Unix systems `cargo binstall` builds noopi from source, in
seconds: it has no dependencies.

## Update and uninstall

```nu
cargo binstall noopi       # noopi: the newest release, by the same command
noopi update               # Pi, the same as `pi update`
noopi --noopi-version      # noopi's own version; `noopi --version` is Pi's

cargo uninstall noopi
rm -r ~/.pi/agent/noopi    # noopi's sessions, runtime files and own Nushell
```

## How it works

```text
noopi                  Rust binary that carries runtime/; writes it to ~/.pi/agent/noopi/runtime/<version>,
                       finds or installs nu, and runs runtime/noopi.nu with it
runtime/noopi.nu       launcher: finds the Pi that `pi` runs and a Node for it, as Pi's launcher would
runtime/cli.mjs        imports that Pi's bundle and calls main(args, { extensionFactories })
runtime/extension.ts   the `nushell` tool, bash → nushell in tool selections, `!` commands
runtime/nushell/       run and config.nu: how the tool and `!` commands start Nushell
```

The binary writes only the runtime files that are missing or differ, each
through a temporary file and a rename. Each noopi version has its own runtime
directory, so the sessions of an older one keep running after an update.
Only a lone `--noopi-version` is the binary's own; every other argument goes
to Pi.

The `nushell` tool is Pi's own shell tool (`createBashToolDefinition`) with
Nushell as its shell: the same streaming output, 2000-line/50 KB truncation
with full output in a temp file, `timeout` argument, abort, process-tree kill,
`PI_*` session variables and codemode results. The transcript shows its
commands as `nu> …`, where Pi shows `$ …` for bash.

Each call runs `nu --config <runtime>/nushell/config.nu -c <command>`. Like
`bash -c`, that skips the user's `config.nu`, `env.nu` and autoload
directories. `PATH` is Pi's, with Pi's `rg` and `fd`.

### Output for the model

Nushell turns a command's resulting value into text in one place, the
`display_output` hook, so `config.nu` decides there, the same way every time,
what the model reads. Instead of boxed tables it writes plain text with no
borders, padding or index column:

```text
nu> ls runtime | where type == file | select name size
name | size
runtime/cli.mjs | 2.3 kB
runtime/extension.ts | 6.6 kB
…

nu> ls runtime | get name        nu> sys host | select name uptime
runtime/cli.mjs                  name: Darwin
runtime/extension.ts             uptime: 1day 17hr 23min 23sec
…
```

- A list prints one item per line. A table prints a header, then rows of cells
  joined by ` | `. A record prints `key: value` lines; a field with text over
  several lines follows its `key:` line indented, as `complete`'s `stdout`.
- Nested values print as JSON. So do strings that would be ambiguous where
  they stand: empty, with line breaks, tabs or outer spaces, or with `|` in a
  table.
- Sizes and durations read as in Nushell (`6.2 kB`). Dates in lists, tables
  and records are relative (`2 days ago`), as in Nushell's tables; a lone date
  also shows its full form. `to json` gives exact values.
- No column is dropped. Without a terminal, Nushell's own tables are 80
  columns wide and lose the columns that do not fit.
- External programs (`git`, `rg`) never reach the hook: their output stays raw
  and streams live.

Where more text would add little, the model reads less:

- A list, table or record of up to 100 items and 16 KB shows in full. A longer
  one shows its first 40 and last 10 items, within 16 KB, around a line that
  says which ones it leaves out: `… 562 rows omitted (41-602 of 612) …`. The
  header stays; Pi, cutting a longer output, would keep its last lines.
- A nested value whose JSON would be over 256 bytes in a table row, or over
  16 KB elsewhere, shows as Nushell summarizes it: `[table 3 rows]`,
  `[list 3 items]`, `{record 2 fields}`.
- Binary shows as its size and first 16 bytes, `[binary 3.6 kB: 89 50 4e 47 …]`,
  instead of a hex dump five times its size. A closure shows as its source.
- Text is never cut, so `to json` writes any value in full and exact. A value
  JSON cannot hold, such as an endless range in a table, falls back to a table
  rather than losing the output.

On eight typical commands this is 78% fewer bytes than Nushell's tables, and
a third less than its most compact built-in table style. Long values shrink
more: `ps` from 30 KB to 3.5 KB, `help commands` from 311 KB (more than Pi
keeps) to 13 KB, a 3.6 kB PNG from a 21 KB hex dump to one line. The tool's
description states all this.

The system prompt lists `nushell` with Nushell rules:

- `;` instead of `&&`, `$env.NAME`, and `^` for externals a builtin shadows.
- `save` or `o>`, since a bare `>` writes no file.
- `| complete` for failing externals.
- Shape data in the pipeline (`where`, `select`, `get`, `skip`, `first`, `length`).
- Only the last value is shown, so several results go into one record.

Pi's rule *Use bash for file operations…* becomes *Use nushell…*, under the
same condition: no `grep`, `find` or `ls` tool active. Codemode scripts call
`tools.nushell(…)`; `tools.bash` does not exist.

## Tool selection

`nushell` takes the place of `bash` in whatever selects the tools, so their
meaning is unchanged:

| Selection | Tools |
|---|---|
| Defaults, `defaultTools` such as `["+codemode"]` | `bash` replaced by `nushell` |
| `--tools read,nushell` | `read`, `nushell` (an explicit list names `nushell`) |
| `--tools read,bash`, or `--exclude-tools nushell` | `bash` itself: the way to get bash in noopi for a run |
| `--tools +nushell`, or any selection with both | both |
| `--no-tools`, a project that removes `bash` | no shell, as in Pi |

It applies to new, resumed, forked and reloaded sessions and `/tree` jumps.
No settings change is needed. Do not put `["-bash", "+nushell"]` in the
shared `defaultTools`: `pi` reads it too and would lose bash.

## Sessions

noopi keeps its sessions in `~/.pi/agent/noopi/sessions`. A session records its
tools, and Pi restores them when it continues the session. In a shared
directory, `pi -c` would continue a noopi session with no shell tool at all.
This was checked: it got only `read`, `edit` and `write`.

- `noopi -c`, `noopi -r` and `/resume` see noopi's sessions; `pi` sees its
  own, unchanged. The directory is flat; Pi still filters it by working
  directory.
- `--session-dir`, or `PI_CODING_AGENT_SESSION_DIR` set before noopi starts,
  still choose. That variable overrides the `sessionDir` setting in Pi, so the
  setting does not move noopi's sessions.
- `noopi --session <file>` can open a Pi session; the replacement of bash is
  then recorded in it, and `pi` continues it without bash
  (`pi --session <file> --tools +bash` brings it back).
- The resume hint printed on exit names `pi`; run it as `noopi --session <id>`.

## `!` and `!!` commands

They run in Nushell the same way as the tool, and their output reaches the
model as in Pi. The `shellCommandPrefix` setting is bash code, so noopi does
not prepend it. As in Pi, they get no `PI_*` session variables.

## Which Pi

noopi runs the Pi that `pi` runs: the first `pi` on `PATH` that is Pi's
managed launcher (`<agent dir>/bin/pi`, next to `<agent dir>/install`) or
npm's link into `@earendil-works/pi-coding-agent`, else the installer's
`~/.pi/agent/install`. With none, noopi stops with `noopi: Pi is not
installed: …`.

For a managed installation noopi does what Pi's launcher does: it puts the
installer's Node (`pi-node`) first on `PATH` and sets
`PI_MANAGED_INSTALL_ROOT`, which `update` needs. For npm it unsets that
variable, as `pi` has it unset.

## Node

noopi uses the Pi installer's Node (`pi-node`) for a managed installation
when there is one, else `node` on `PATH`. Pi needs the Node that
`engines.node` of its package names: 22.19 or newer for Pi 1.9. A version manager's `node` shim,
such as vite-plus's, picks the version by directory. In a project that pins
Node 20, that `node` is too old, and `pi` stops there with `SyntaxError: …
'node:module' does not provide an export named 'enableCompileCache'`.

noopi checks `node --version` at each start (about 30 ms). When it is too
old, noopi asks each `node` on `PATH` from the home directory, and starts
with the first that is new enough. `PATH` is not changed, so the commands
that noopi runs in that project still get the project's Node. With no such
`node`, noopi stops with `noopi: Pi needs Node 22.19.0 or newer, but …`.

## Limits

- Pi's own interface text still says bash: the `! bash` startup hint, the `$`
  in `!` command rows, `pi` in `--help`. Full output files are named
  `pi-bash-*.log`.
- `print` and an explicit `table` bypass the hook. They print psql-style
  tables without index column or footer, 80 columns wide without a terminal,
  so wide tables lose columns there; a final record does not. Nor are they
  abbreviated.
- The hook formats only the items it shows, in Nushell: a table of 20,000
  rows takes about 0.05 s more than the command.
- Extensions that act on the `bash` tool by name do not see `nushell` calls.
  An example is pi-claude-bridge's default 120-second timeout for bash calls of
  Claude models: `nushell` calls have no default timeout, like bash in Pi
  without the bridge.
- cmux injects its Pi extension only into commands named `pi`.
- Child processes inherit `PI_CODING_AGENT_SESSION_DIR`, so a `pi` started
  from inside noopi stores its sessions with noopi's.
- noopi's own Nushell, when there is no `nu` on `PATH`, is per Nushell version.
  A noopi that pins a newer one installs it at its first start; the old one
  stays in `~/.pi/agent/noopi/nu` until removed. So do old runtime
  directories, of a few kB each.
- macOS and Linux only: the tool's shell, `nushell/run`, is a POSIX `sh` script.

## Development and release

With [just](https://just.systems), Nushell, Node 22.19+ and Pi on `PATH`:

```nu
just check                            # lint and every test; verifies the crate as published
just version minor                    # preview the next release; no writes
just version minor --apply --release  # commit, tag vX.Y.Z, push, publish the GitHub Release
```

The GitHub Release starts the Release workflow: the CI checks, the archives
for the four targets with their `SHA256SUMS` on the release, then the crate on
crates.io (repository secret `CARGO_REGISTRY_TOKEN`). `cargo binstall` takes
`releases/download/v<version>/noopi-<version>-<target>.tar.gz`. CI builds the
same archives on every push, and tests with the latest Pi from npm.

The end-to-end tests (`tests/noopi.test.ts`) run the binary built from the
checkout against a fake local model, in temporary agent and working
directories, offline. They check the declared tools, the prompt rules, what
output reaches the model, tool selections, sessions, `!` commands,
subcommands, the runtime directory, which Pi runs, noopi's own Nushell (with a
fake Cargo) and the choice of Node. They never touch `~/.pi/agent`, install
anything or call a real model. The display tests (`tests/display.nu`) run
`nushell/run` the way Pi does and check each layout, abbreviation, summary and
fallback.

Verified on Pi 1.9.0, Nushell 0.116.0 and Node 26.15.0 (macOS): these tests,
and interactive mode by hand. CI runs the tests on Ubuntu and macOS with
Node 24.
