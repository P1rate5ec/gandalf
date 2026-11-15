# Task r3, the import-boundary check: independent review

Date: 2026-11-14. Tree: `task/caps_boundaries` at `88b153f` (the rewritten check under
`scripts/import_boundaries/`). Rulings: D-030.

Two reviewers were used. The first read the code and was halted by the session's safety check when
it moved on to building fixtures; it left five untested leads and no verdict. The second, an opus
agent that wrote neither the check nor its tests, was given a narrower brief (imports, resolution,
the graph and the rules; no run-time code generation or process-level behaviour) and completed it.
What follows is the second review. Fixtures were run in the reviewer's own clones and each serious
finding was confirmed against what `tsx` or Node actually loads.

## Verdict: NOT APPROVED

Baseline, all green: `pnpm boundaries` prints `ok`; the five boundary test files pass (122 of
122); `tsc --noEmit` and `biome check scripts` are clean. The check is nonetheless wrong in five
ways that leave a real public-to-owner dependency unreported.

## Serious (a real cross-layer dependency goes unreported)

| Id | Finding |
|---|---|
| RB-1 | Code whose real path is inside `node_modules` is never walked. A hand-vendored package, a pnpm `file:` copy under `.pnpm`, or a package importing another package that is a symlink to `src/owner` all hide the chain. (`tsx` loaded the owner module for the `file:` layout.) A `link:` or workspace package outside `node_modules` is handled correctly |
| RB-2 | A bare specifier that resolves nowhere is treated as a third-party package and not reported, against the ruling that an unresolvable import is a problem. It is what makes RB-3 silent |
| RB-3 | `paths` inherited through `extends` are resolved against the declaring file's directory, ignoring the child's `baseUrl`; `tsx` loads the owner file while the check reports nothing |
| RB-4 | The tokenizer reads `/` after `default` as division: `export default /'/; import "../owner/secret.ts"; //'` hides the import |
| RB-5 | An owner file whose real path is outside `src/` (the owner folder, or a file in it, is a symlink) is not recognised as owner code: ownership is judged by real path only |

## Minor

| Id | Finding |
|---|---|
| RB-6 | Layer folder names are compared case-sensitively: an owner folder created as `src/Owner/` on this case-insensitive volume silently disables the rule |
| RB-7 | A new top-level folder under `src/` is allowed by default, and a new public entry folder is not a root |
| RB-8 | Valid code refused as unparseable: JSX; a generic arrow in `.tsx`; a regex after `}`; `class {} / 1`; `await /x/`, `yield /x/`, `for (… of /x/…)`; a unicode-escaped identifier. A class method named `import(x)` is reported as a dynamic import. The real tree uses none of these |
| RB-9 | A `tsconfig.json` with comments, an `extends` naming a package, or a missing project root ends in an uncaught error and a stack trace instead of a formatted violation |
| RB-10 | A directory whose `main` points at a folder is reported unresolved (a false report) |
| RB-11 | The walk slows sharply with chain depth (250 files 0.45 s; 2 000 files 9.3 s; 10 000 did not finish in six minutes), because each node's chain is rebuilt |
| RB-12 | Messages name the construct and line but not the remedy |

## The five leads left by the first reviewer
1. Third-party packages not walked: confirmed serious (RB-1).
2. Letter case of real paths: safe. `realpathSync.native` returns the on-disk case and every call
   uses it. The remaining case problem is the folder names (RB-6).
3. `tsconfig` handling: partly. File `extends` is followed but the result does not match
   TypeScript (RB-3); package `extends` and comments are refused (RB-9); a subfolder `tsconfig`
   is ignored, which becomes an acceptable "unresolved" report once RB-2 is fixed.
4. The two passes resolving from different bases: no harmful disagreement (the first pass is a
   superset; it can only cause a false report).
5. Module-loader hooks: out of scope for a static import check; they are process configuration,
   and belong to a separate pinned check on the start commands.

## Found sound
- Parsing: TypeScript 7.0.2 indeed ships no stable parser API. Of 70 hand-written constructs all
  were handled correctly except RB-4 and RB-8. Against all 203 project files under `src/` an
  independent extraction matched exactly: 876 specifiers, no difference, nothing thrown.
- Resolution matches Node or `tsx`, or is a safe superset, for nested conditions, subpath
  patterns, self-reference, `.js`/`.ts` duals, percent-encoding and query strings, directory
  `index` and `main`, symlinked files and folders, a hard link, composed and decomposed Unicode
  names, `file:` URLs, absolute paths and `paths` with extension substitution.
- The graph walk: chains through `scripts/`, re-export files and `.d.ts`; cycles terminate; two
  roots sharing a hop each get a report; opaque modules are reported.
- Rule parity: the rule bodies are identical to the previous check; nothing was dropped. Widened:
  roots matched by listed or real path, the owner rule transitive, more extensions scanned.
- Robustness: an unreadable file, a binary file with a `.ts` name, a 15 MB file, paths with
  spaces and a malformed `package.json` all fail closed.

## Do the tests test it: 20 mutations of the check
Twelve were killed. Eight survived, each a gap in the proofs: no `exports` handling; symlinked
directories not listed; no percent-decoding; the listed path not used as a second base; an opaque
module not reported; `/` after `}` read as a regex; `export type … from` dropped; a `node_modules`
link into `src/` not followed. Cause: most of the "beyond the nine" tests assert only that some
problem names the file, so a change that turns a correct resolution into "unresolved" still
passes. They should assert the rule and the resolved target.

## Restrictions added beyond the ruling
The public layer today uses none of `globalThis`, `cluster`, `inspector`, `repl`, `node:test`,
`node:process`; `process` appears in comments only; `.constructor` five times, all
`.constructor.name` (allowed). Reviewer's view: keep computed or aliased `process`, `.constructor`
and the three modules; relax the bare string `"constructor"` and plain `globalThis.<name>` /
`typeof globalThis`.

## Not checked
`--preserve-symlinks`, `NODE_PATH`, Windows paths, a case-sensitive volume, the `.mts`/`.cts`
format rules, and (by scope) run-time code generation and process-level behaviour, which stay a
registered limit of static checking: a computed property key that reaches `Function` cannot be
seen by any import check.
