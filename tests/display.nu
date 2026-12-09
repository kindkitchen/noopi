# How noopi's Nushell writes results (runtime/nushell/config.nu), run through
# runtime/nushell/run as Pi runs it: no terminal, output captured. Reads and
# writes nothing else. Run: nu -n tests/display.nu
use std/assert

def shown [command: string] {
    let run = ($env.CURRENT_FILE | path dirname | path join .. runtime nushell run | path expand)
    let result = (^$run -c $command | complete)
    assert equal $result.exit_code 0 $result.stderr
    $result.stdout | str trim --right --char "\n"
}

# Lines for the numbers in `range`, written by `line` or as they are.
def numbered [range: range, line?: closure] {
    $range | each {|i| if $line == null { $"($i)" } else { do $line $i } }
}

def main [] {
    # Tables: a header and rows, no borders, padding or index, and no columns dropped.
    let wide = ('' | fill --character x --width 120)
    assert equal (shown $"[{wide: '($wide)', next: 1}]") $"wide | next\n($wide) | 1"
    assert equal (shown '[{a: 1, b: x}, {a: 2, c: null}]') "a | b | c\n1 | x | \n2 |  | "
    assert equal (shown '[{name: "a | b"}, {name: ""}]') "name\n\"a | b\"\n\"\""

    # Lists: one item per line; ambiguous strings as JSON.
    assert equal (shown '[a b]') "a\nb"
    assert equal (shown '["", " x", "two\nlines", 1kb]') "\"\"\n\" x\"\n\"two\\nlines\"\n1.0 kB"
    assert equal (shown '1..3') "1\n2\n3"
    assert equal (shown '[[1 2] {a: 1}]') "[1,2]\n{\"a\":1}"
    assert equal (shown '[] | where false') '[]'

    # Records: key: value lines, text with several lines as an indented block.
    assert equal (shown '{a: 1, b: {c: [1 2]}, when: (date now)}') "a: 1\nb: {\"c\":[1,2]}\nwhen: now"
    assert equal (shown "^sh -c 'echo one; echo two; exit 3' | complete") "stdout:\n  one\n  two\nstderr: \"\"\nexit_code: 3"
    assert equal (shown '{}') '{}'

    # Up to 100 items show in full; more show the first 40 and last 10, saying which are left out.
    assert equal (shown '1..100 | each {|i| $i }') (numbered 1..100 | str join "\n")
    assert equal (shown '1..101 | each {|i| $i }') ([...(numbered 1..40) '… 51 items omitted (41-91 of 101) …' ...(numbered 92..101)] | str join "\n")
    assert equal (shown '1..612 | each {|i| {n: $i} }') (['n' ...(numbered 1..40) '… 562 rows omitted (41-602 of 612) …' ...(numbered 603..612)] | str join "\n")
    let field = {|i| $"k($i): ($i)" }
    assert equal (shown '1..150 | reduce --fold {} {|i, all| $all | insert $"k($i)" $i }') ([...(numbered 1..40 $field) '… 100 fields omitted (41-140 of 150) …' ...(numbered 141..150 $field)] | str join "\n")
    # And no more than about 16 KB: most for the first items, the rest for the last.
    let line = ('' | fill --character x --width 3000)
    assert equal (shown $"1..10 | each { '($line)' }") ([$line $line $line $line '… 5 items omitted (5-9 of 10) …' $line] | str join "\n")
    assert equal (shown $"1..6 | each { '($line)' }") ([$line $line $line $line '… 1 item omitted (5 of 6) …' $line] | str join "\n")
    # Strings are never cut.
    assert equal (shown $"'($line)($line)($line)($line)($line)($line)'") ($line | fill --character x --width 18000)

    # Nested values over 256 bytes of JSON in a table row, or over 16 KB elsewhere, are summarized.
    assert equal (shown '[{a: (1..100 | each {|i| $i }), b: {x: 1}}]') "a | b\n[list 100 items] | {\"x\":1}"
    assert equal (shown '[{t: (1..30 | each {|i| {n: $i} }), r: (1..40 | reduce --fold {} {|i, all| $all | insert $"k($i)" $i })}]') "t | r\n[table 30 rows] | {record 40 fields}"
    assert equal (shown $"[{t: [{s: '($line)'}]}]") "t\n[table 1 row]"
    assert equal (shown '{a: (1..10000 | each {|i| $i })}') 'a: [list 10000 items]'

    # Binary as its size and first 16 bytes; closures as their source.
    assert equal (shown '0x[00 ff 10 20]') '[binary 4 B: 00 ff 10 20]'
    assert equal (shown '0x[00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10]') '[binary 17 B: 00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f …]'
    assert equal (shown '[{b: 0x[ff]}]') "b\n[binary 1 B: ff]"
    assert equal (shown '{f: {|| 1}}') 'f: {|| 1}'
    assert equal (shown '[{f: {|x| $x | str length }}]') "f\n\"{|x| $x | str length }\""

    # Single values as Nushell prints them; strings and external output as they are.
    assert equal (shown '1.5kb') '1.5 kB'
    assert equal (shown '"a | b"') 'a | b'
    assert equal (shown '^printf "x  |  y\n"') 'x  |  y'
    assert equal (shown 'null') ''
    assert ((shown 'date now') | str ends-with '(now)')

    # What JSON cannot hold falls back to a table instead of losing the output.
    assert equal (shown '[{r: (1..)}]') "  r  \n-----\n 1.. "

    # print bypasses the hook: a psql-style table without index column or footer.
    assert equal (shown 'print ([{a: 1}] | table); 2') " a \n---\n 1 \n\n2"
    assert equal (shown 'print (1..30 | each {|i| {a: $i} } | table); 2' | lines | last 3) [' 30 ' '' '2']
    print 'noopi display tests passed'
}
