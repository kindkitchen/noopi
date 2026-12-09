# The only config that noopi's nushell tool and `!` commands load.
# Their output goes to the model and Pi's transcript, not to a terminal. Nushell
# turns a command's resulting value into text through display_output; this hook
# writes it as plain text, without borders, padding or index column:
#   string        as is
#   list          one item per line
#   table         a header line, then one line per row, cells joined by " | "
#   record        one `key: value` line per field; text with several lines
#                 follows its `key:` line indented, as `complete`'s stdout
#   nested value  JSON, as are strings that would be ambiguous where they stand
#   other value   as Nushell prints it (6.2 kB, 1day 2hr, a date with its age)
# Dates in lists, tables and records are relative (2 days ago), as in Nushell's
# tables. External programs' output never reaches the hook: it stays raw and
# streams.
#
# What the model reads stays short where more text would add little:
#   - A list, table or record of over 100 items or 16 KB shows its first 40 and
#     last 10 items, within 16 KB, around a line such as
#     `… 562 rows omitted (41-602 of 612) …`. Pi would keep the end of a longer
#     output, without the header. Only the shown items are formatted.
#   - A nested value whose JSON is over 256 bytes in a table row, or over 16 KB
#     elsewhere, shows as Nushell summarizes it: [table 3 rows], [list 3 items],
#     {record 2 fields}. `get` shows it.
#   - Binary shows as its size and first 16 bytes, not a hex dump.
#   - A closure shows as its source.
# Strings are never cut; `to json` writes a whole value as a string.

# What bypasses the hook (print, an explicit `table`, the fallback below) is a
# psql-style table without index column or footer. Without a terminal it is 80
# columns wide.
$env.config.table.mode = "psql"
$env.config.table.index_mode = "never"
$env.config.footer_mode = "never"

$env.config.hooks.display_output = {||
    let value = $in
    let kind = ($value | describe --detailed).type
    # The limits described above.
    let full = 100
    let head = 40
    let tail = 10
    let budget = 16 * 1024
    let cell_max = 256
    let count = {|n, singular, plural| $"($n) (if $n == 1 { $singular } else { $plural })" }
    # Text as is, or as JSON where it would be ambiguous; `in_table` when " | " separates cells.
    let text = {|s, in_table|
        if $s == "" or $s =~ '[\r\n\t]|^\s|\s$' or ($in_table and $s =~ '\|') { $s | to json } else { $s }
    }
    # One value in a list, table or record.
    let cell = {|v, in_table|
        match ($v | describe --detailed).type {
            "nothing" => ""
            "string" => (do $text $v $in_table)
            "closure" => (do $text (view source $v) $in_table)
            "datetime" => ($v | date humanize)
            "binary" => {
                let size = ($v | bytes length)
                let bytes = ($v | first 16 | encode hex --lower | str replace --all --regex '(..)(?=.)' '$1 ')
                $"[binary ($size | into filesize): ($bytes)(if $size > 16 { ' …' })]"
            }
            "list" | "record" | "range" => {
                let json = ($v | to json --raw --serialize)
                if ($json | str length --utf-8-bytes) <= (if $in_table { $cell_max } else { $budget }) {
                    $json
                } else if ($v | describe --detailed).type == "record" {
                    $"{record (do $count ($v | columns | length) field fields)}"
                } else if ($v | describe) =~ '^table' {
                    $"[table (do $count ($v | length) row rows)]"
                } else {
                    $"[list (do $count ($v | length) item items)]"
                }
            }
            _ => ($v | into string)
        }
    }
    # The lines of `items`, each written by `line`: all of them, or the first and last ones.
    let abbreviated = {|items, line, singular, plural|
        let total = ($items | length)
        let lines = if $total <= $full {
            $items | each {|item| do $line $item }
        } else {
            [...($items | first $head) ...($items | last $tail)] | each {|item| do $line $item }
        }
        if $total <= $full and ($lines | str join "\n" | str length --utf-8-bytes) <= $budget {
            $lines
        } else {
            # The leading `candidates` that fit in `limit` bytes, at least one.
            let fit = {|candidates, limit|
                mut kept = []
                mut size = 0
                for candidate in $candidates {
                    $size += ($candidate | str length --utf-8-bytes) + 1
                    if $size > $limit and ($kept | is-not-empty) { break }
                    $kept = ($kept | append $candidate)
                }
                $kept
            }
            # The head gets most of the budget, the tail the rest.
            let first = (do $fit ($lines | first $head) ($budget * 4 // 5))
            let room = $budget - ($first | str join "\n" | str length --utf-8-bytes)
            let last = (do $fit ($lines | skip ($first | length) | last $tail | reverse) $room | reverse)
            let from = ($first | length) + 1
            let to = $total - ($last | length)
            if $to < $from {
                [...$first ...$last]
            } else {
                let which = if $to == $from { $"($from) of ($total)" } else { $"($from)-($to) of ($total)" }
                [...$first $"… (do $count ($to - $from + 1) $singular $plural) omitted \(($which)\) …" ...$last]
            }
        }
    }
    # A failing hook would lose the command's output; what it cannot write becomes a table.
    try {
        match $kind {
            "nothing" => null
            "string" => $value
            "closure" => (view source $value)
            "binary" => (do $cell $value false)
            "list" | "range" => {
                let items = if $kind == "range" { $value | each {|item| $item } } else { $value }
                if ($items | is-empty) {
                    "[]"
                } else if ($items | describe) =~ '^table' {
                    let columns = ($items | columns)
                    let row = {|row| $columns | each {|column| do $cell ($row | get --optional $column) true } | str join " | " }
                    [($columns | str join " | ") ...(do $abbreviated $items $row row rows)] | str join "\n"
                } else {
                    do $abbreviated $items {|item| do $cell $item false } item items | str join "\n"
                }
            }
            "record" => (if ($value | is-empty) { "{}" } else {
                let field = {|field|
                    if ($field.value | describe --detailed).type == "string" and $field.value =~ '\n' {
                        [$"($field.key):" ...($field.value | lines | each {|line| $"  ($line)" })] | str join "\n"
                    } else {
                        $"($field.key): (do $cell $field.value false)"
                    }
                }
                do $abbreviated ($value | transpose key value) $field field fields | str join "\n"
            })
            _ => $value
        }
    } catch {
        $value | table --width 200
    }
}
