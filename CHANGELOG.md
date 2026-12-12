# Changelog

## 1.0.0 — 2026-12-13

First release.

- Language core (`src/fx9.js`, zero dependencies, Node + browser):
  lexer, parser, type checker, effect checker, tree-walking
  interpreter, JavaScript compiler, and formatter.
- Typed effects (`!pure`, `!io`, `!fs`, `!clock`, `!random`) inferred
  transitively and checked against declarations; `unsafe` rejected.
- Value semantics: deep copy on binding, assignment, arguments, return.
- Capability-gated runtime: file access is opt-in (`--allow-fs`).
- CLI (`check`, `run`, `compile`, `fmt`, `effects`, `repl`, `serve`),
  web playground, three examples, and an MCP stdio server with four
  tools (`fx9_check`, `fx9_run`, `fx9_compile`, `fx9_format`).
- 27 automated tests (`node --test`), all passing.
