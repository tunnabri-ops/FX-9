# FX-9

A small, safe programming language with **typed effects** and **value
semantics** — in one zero-dependency JavaScript file.

Every function declares what it is allowed to do:

```fx9
fn greet(name: string) -> string !pure {
    return "Hello, " + name + "!";
}

fn main() -> void !io {
    print(greet("world"));
}
```

The checker infers the effects each function actually uses — including
transitively, through the functions it calls — and rejects the program
when the declaration and the reality disagree. A `!pure` function
provably cannot print, read a file, check the clock, or roll dice.
There is no escape hatch: the word `unsafe` is rejected by name.

Values are copied on binding, assignment, argument passing, and return,
so mutating a list in one place never surprises another:

```fx9
fn main() -> void !io {
    let a = [1, 2, 3];
    mut b = a;
    b[0] = 99;
    print(str(a)); // [1, 2, 3] — untouched
}
```

## Effects

| Effect | Grants | Built-ins |
|---|---|---|
| `!pure` | nothing (the default) | — |
| `!io` | printing | `print` |
| `!fs` | file access | `read_file`, `write_file` |
| `!clock` | current time | `now` |
| `!random` | randomness | `randint` |

Effects compose: if `main` calls a `!random` function and prints the
result, `main` must declare `!io, !random`. At run time, effects are
also capability-gated — the CLI grants `!io`, `!clock`, and `!random`
by default, but file access needs an explicit `--allow-fs`.

## Quick start

Requires Node.js 18+. No dependencies to install.

```bash
git clone https://github.com/tunnabri-ops/FX-9.git
cd FX-9

node src/cli.js check examples/stats.fx9     # type + effect check
node src/cli.js run examples/stats.fx9       # run main()
node src/cli.js effects examples/effects.fx9 # declared vs inferred
node src/cli.js compile examples/hello.fx9   # print equivalent JavaScript
node src/cli.js fmt examples/hello.fx9       # canonical formatting
node src/cli.js repl                         # evaluate expressions
node src/cli.js serve                        # web playground on :4179
npm test                                     # 27 tests
```

## Language tour

- **Types:** `int`, `float`, `bool`, `string`, `void`, `list<T>`.
  Function parameters and return types are annotated; local bindings
  are inferred (an annotation is allowed and checked).
- **Bindings:** `let` is immutable, `mut` can be reassigned and have
  its list items changed. Parameters are immutable.
- **Control flow:** `if` / `else`, `while`, `for x in list`, recursion.
- **Operators:** `+ - * / %`, comparisons, `==` / `!=`, `and` / `or` /
  `not` (short-circuiting). `+` also concatenates strings and lists.
- **Built-ins:** `print`, `len`, `push` (returns a new list), `str`,
  `range`, `assert`, plus the effectful ones in the table above.
- **Comments:** `// line` and `/* block */`.

The checker catches, with line numbers: undeclared or unknown effects,
type mismatches, wrong argument counts, undefined names and functions,
reassigning an immutable binding, non-bool conditions, mixed-type
lists, and duplicate declarations. The interpreter adds clean runtime
errors for division by zero, out-of-range indexes, failed assertions,
ungranted effects, and runaway loops (a step limit, default 1,000,000).

## Use it as a library

`src/fx9.js` works in Node and in the browser (global `FX9`):

```js
const fx9 = require('./src/fx9');

fx9.check(source);   // { ok, errors, functions: [{ declaredEffects, inferredEffects, ... }] }
fx9.run(source);     // { value, output } — grants !io/!clock/!random, never !fs
fx9.compile(source); // readable JavaScript, effect summary in the header
fx9.format(source);  // canonical formatting
```

`run` accepts `{ allow, host, maxSteps }` to control granted effects
and inject `print` / `now` / `randint` / `readFile` / `writeFile`
implementations — handy for tests and sandboxes.

## MCP server

`node src/mcp.js` starts a dependency-free MCP stdio server with four
tools for AI agents: `fx9_check`, `fx9_run` (never grants `!fs`),
`fx9_compile`, and `fx9_format`. See [SKILL.md](SKILL.md).

## Honest limits

FX-9 is a teaching-scale language, not a systems language: no structs,
maps, closures, modules, or generics beyond `list<T>`; no tail-call
optimisation (deep recursion uses the JS stack); compiled output
targets Node-style JavaScript; and the checker is a single pass, so a
few error messages point at the enclosing function rather than the
exact call. What it does claim — effect checking, value semantics,
capability gating — is covered by the test suite.

## Inspired by

[anomalyco/blood](https://github.com/anomalyco/blood), a safe systems
language built on typed effects and value semantics. FX-9 is an
original, much smaller take on the same two ideas; no code is shared.

## License

MIT — see [LICENSE](LICENSE).
