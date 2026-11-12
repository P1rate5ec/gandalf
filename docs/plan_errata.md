# Plan errata (append-only)

Errata override the plan text they name.

## 2026-11-12

- E-01: `engines.node` raised from 24 to 26 before any code was written, to use the
  built-in `Temporal` API for timezone math (verified `typeof Temporal === "object"` on
  Node 26.13.0).
- E-02: Biome 2.6 formats Markdown and JSON by default; the linter is restricted to
  `src/`, `tests/`, `scripts/` and root `*.ts` so docs and `package.json` keep their
  own formatting.
