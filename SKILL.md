# FX-9 — agent skill

FX-9 is a small language with typed effects and value semantics.
Use it when a task needs a tiny, auditable program whose side effects
must be provably limited, or to teach/check effect discipline.

## Run the MCP server

```bash
node src/mcp.js
```

Tools (each takes `{ "source": "<program>" }`):

- `fx9_check` — type- and effect-check; returns errors plus declared
  vs inferred effects per function. Always check before running.
- `fx9_run` — run `main()` with `!io`, `!clock`, `!random` granted.
  `!fs` is never granted through MCP.
- `fx9_compile` — equivalent readable JavaScript.
- `fx9_format` — canonical formatting.

## Writing FX-9

- A program is one or more `fn` declarations; `main` is the entry point.
- Signature: `fn name(a: int, b: string) -> bool !pure { ... }`.
  Effects: `!pure` (default), `!io`, `!fs`, `!clock`, `!random`.
  A function must declare every effect it uses, including effects of
  functions it calls.
- Types: `int`, `float`, `bool`, `string`, `void`, `list<T>`.
- `let` is immutable, `mut` is reassignable. Values are copied, so
  `mut b = a; b[0] = 99;` never changes `a`.
- Built-ins: `print` (!io), `len`, `push` (new list), `str`, `range`,
  `assert`, `now` (!clock), `randint` (!random),
  `read_file` / `write_file` (!fs).
- There is no `unsafe`, no structs/maps/closures/modules. Keep
  programs small and single-file.

## CLI equivalents

```bash
node src/cli.js check program.fx9
node src/cli.js run program.fx9            # add --allow-fs for files
node src/cli.js compile program.fx9
```
