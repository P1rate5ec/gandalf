# Review: the import-boundary check rewritten (lane C, commit `6431231` on `rebuild/boundaries`)

Date: 2026-11-16. Reviewer: an independent agent (opus) that wrote none of the code, working in
its own copy with inert text fixtures; filed by the coordinator. Scope of the review: the static
analysis only (finding imports, resolving them, the graph, the rule table, failing closed).

## Verdict, round 0: NOT APPROVED

Most of the rewrite is sound: SEC-8.1 to 8.9 are all closed, RB-2 to RB-12 of the earlier review
are closed, 49 of 60 mutations are caught, the real tree is clean and the command contract is
unchanged. What blocks it is the reader. The lexer claims that every place where a `/` may be
division or a regular expression is tried both ways. That is not so, and where it guesses wrong
an import disappears. Two planted files passed biome, `tsc` and `pnpm boundaries` together while
importing owner code from the receptionist folder.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| BR-1 | High | Slash readings treated as certain that are wrong: a control word used as a property name (`r.if(4) / ...`), `Symbol.for(...)`, `extends` followed by a regular expression, prefix `++` and `--` (`lexer.ts` 313, 324-325, 329, 496-503). The import after it is never seen. Same class as RB-4 of the earlier review | See "The ruling on the reader" below |
| BR-2 | Medium | A trusted development dependency can load owner code by a literal path the graph never sees (`tsImport` from `tsx/esm/api`) | Fix: a development dependency is not importable from `src/` (type-only `@types/*` excepted) |
| BR-3 | Medium | Invariant 5 is enforced by a short deny-list of vendor packages; other vendor SDKs pass | Fix: an allow-list per layer of the packages it may import; vendor SDKs only under `src/adapters/` (and the database driver under `src/db/`) |
| BR-4 | Medium | Code-loading constructs slip past through ordinary syntax: `const { eval: run } = globalThis`, `{ Function: F }`, `import { dlopen } from "node:process"`, `{ constructor: AsyncFn } = async () => 1`; in `.tsx` an apostrophe in text hides `process.getBuiltinModule(...)` | Fix: these names are flagged in any position that is not a plain property read; the cross-check covers them |
| BR-5 | Medium | A public entry point is recognised only by a direct import: a command that reaches the brain app through a re-export, `src/index.ts`, or `src/http/server.ts` can import both worlds unreported | Fix, stated as invariant 1 itself: no file's import closure may hold both a file in a public folder and a file in an owner folder |
| BR-6 | Low | HTML-like comments in a `.cjs` file hide a `require` | Closed by the ruling on the reader |
| BR-7 | Low | Two non-literal loads unreported (`t ? 2 * import(name) : 0`; `const { require: load } = module`) | Fix |
| BR-8 | Low | False positives an ordinary file could hit: seven divisions after `!` make a file unparseable "at line 1"; a JSX apostrophe; the bare string `"evals"`; `v.constructor === Object`; `require.main === module`; a `.tsx` comment mentioning an import | Fix each; a refusal names the line and what to do |
| BR-9 | Low | A folder that can be read but not searched, and a FIFO with a source extension, are skipped silently | Fix: what cannot be inspected is a violation |
| BR-10 | Low | Forbidden names compared case-sensitively (`Package.json`, `Node_Modules/`) on a disk that is not | Fix |
| BR-11 | Low | The rest of RB-1: a trusted package re-exporting a `link:` dependency that points into `src/owner`; a tampered install | Narrow it: any `link:` or `file:` dependency, or `node_modules` link, that points into the project is refused. A tampered install stays a registered limit |
| BR-12 | Info | `docs/architecture.md:117` overstates the layout check; one test claims a cross-check that does not run and accepts either outcome; no size cap (a 50 MB file takes 8.7 s and 2.3 GB); a long chain is printed as one 249 KB line; nothing stops the public closure from reaching `src/http/admin` | Fix the document and the test; add a size cap that fails closed; shorten a long chain in the output; add a rule that the public closure does not reach `src/http/admin` |

Mutation survivors that are real test gaps, each to get a test: the uncertain `of`/`await`/`yield`
reading; the NUL-byte check; the hashbang skip; bare `baseUrl` resolution; `module.require`;
`process.binding`; the cross-check's `require` pattern; `.jsx` files being cross-checked; a
lockfile and `package.json` version-range mismatch; the tarball-resolution check.

The named exception (`src/adapters/eval_models/*` imports `src/evals/ports.ts`) is acceptable:
`ports.ts` imports nothing.

## The ruling on the reader (coordinator, 2026-11-16)

This is the third reader written by hand for this check (the original script, the rewrite on the
other computer that failed two reviews, and this one), and the third to fail on the same class of
defect: deciding from text alone whether a `/` starts a regular expression. Repairing the four
cases found would leave the class open. Ruling:

1. The imports of a file are read by the parser that runs the code. `tsx` executes this project
   through esbuild; the checker asks the same esbuild (the exact version `tsx` depends on,
   declared as a development dependency; it is already in the lockfile and the store, so nothing
   is downloaded) for every import, `require`, dynamic `import()` and `require.resolve` in each
   file, and treats esbuild's warning for a non-literal load as a violation.
2. The lexer stays as a second, independent reader. The rules are applied to the union of what
   the two readers find, so a missed import now needs both to be wrong in the same place. A
   file esbuild cannot parse is a violation. A file only the lexer cannot read is not refused
   for that alone; its type-only imports are then found by a plain pattern.
3. Constructs that load code without an import statement (BR-4, BR-7) stay with the token scan,
   fixed as the table says.

## Verified and found sound

Scope and honesty (only the checker, its tests, the helper and one paragraph of the document; no
test skipped or deleted; the one rewritten assertion is the output format). Resolution: `imports`
with nested conditions and arrays, self-reference, `paths` and `baseUrl`, percent-encoding,
letter case, query strings, extension swaps, folder `main`, triple-slash references,
`import.meta.resolve`, escaped `require`, nested templates, type-only imports, `export *` chains.
Package trust: `npm:` aliases, `node_modules` under `src/` and shadowing refused; scoped packages
with peer suffixes trusted. Fail-closed inputs: an unreadable file, a folder with no permissions,
a binary file with a source extension, symlink loops, an empty or missing `src/`, 20,000 nested
parentheses. Run times: the real tree 410 ms in the checker (2.7 s for `pnpm boundaries`);
10,000 files in under 5 s.

## Reviewer's commands (in its own copy)

`pnpm lint` 0; `pnpm typecheck` 0; `pnpm boundaries` 0; `npx vitest run tests/security` 0 (11
files, 391 tests); its fixture runners; a 60-mutation script.

## Re-review of fix round 1 (commit `918da1d`): NOT APPROVED

BR-1 to BR-12 are all CLOSED, as are RB-1 to RB-12 and SEC-8.1 to 8.9. The new reader holds for
imports: no fixture found an import that neither reader saw; the seven fail-closed cases for
loading esbuild all refuse; the option that points the checker at another toolchain cannot be
reached from the command line; the process exits promptly on success, on a violation and on a
thrown error. 16 of 27 new mutations are caught. The fourteen rewritten assertions are covered
by the rulings or are stronger than before.

What blocks it is no longer imports but constructs that load code without an import statement,
which only the lexer reads:

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| BR2-1 | High | The identifiers `of`, `await` or `yield` followed by `++`, `--` or `!` and then `/` are read as the start of a regular expression, with certainty; a code-loading construct after it is hidden (`of++ / 2 + process.getBuiltinModule("module").createRequire(...)(...)` in a receptionist file passes biome, `tsc` and the boundary check) | See "The second ruling on the reader" |
| BR2-2 | High | When the lexer refuses a file, the plain-text fallback catches only call and dot forms: `Reflect.construct(Function, [...])`, `const run = eval`, `const { constructor: AF } = async () => 1` pass in such a file | Same ruling |
| BR2-3 | Medium | `one-world-per-closure` is silent on any import cycle (two files importing each other, a file importing itself, the BR-5 case with a cycle) | Fix: the rule works on strongly connected components |
| BR2-4 | Low | Owner files are exempt from the one-world rule while the document says otherwise; neither is pinned | Ruled: the exemption is intended. Invariant 1 forbids the public world reaching owner code, not the reverse. The document is corrected and a test pins it |
| BR2-5 | Low | The fallback flags words in comments and in JSX text | Comments are closed by the ruling below (the text scanned has no comments); JSX text stays a fail-closed false positive, registered (the tree has no JSX) |
| BR2-6 | Low | Only the deepest meeting point of the two worlds is reported, so findings surface one per fix | Registered |
| BR2-7 | Info | A type-only import from a development dependency in `src/` is refused although it is erased at run time | Ruled: allowed (type-only imports load nothing) |
| BR2-8 | Info | An esbuild planted inside `node_modules` with the matching version would be accepted (needs a tampered install); a folded specifier shows line 0 | Registered |

Mutation survivors that are real gaps, each to get a test: an esbuild warning for no file in the
batch ignored; the second read for `require.resolve` off; the fallback's type-only references
off; the fallback's code-loading scan off; every esbuild finding dropped (no test asserts a
finding only esbuild reports); owner files counted in the one-world rule.

### The second ruling on the reader (coordinator, 2026-11-16)

The first ruling moved import reading to the parser that runs the code and kept the lexer as a
second reader. The same class of defect then showed up in the one job still left to the lexer
alone. The same remedy is applied: code-loading constructs inside the public closure are also
looked for in esbuild's own printed output of each file (types erased, comments removed), by
plain patterns that need no lexing: a word such as `eval`, `Function`, `createRequire`,
`getBuiltinModule`, `dlopen` anywhere in that output, and `constructor` in any form other than a
class's own constructor declaration, is a finding, whether it sits in code, a string or a regular
expression. The lexer's token scan stays as the second reader and the findings are the union.
This fails closed: a string that merely contains such a word in a public file is refused, with a
message that says so. If the real tree trips over it, that is reported, not loosened silently.

Round 2 is the last fix round for this lane. A final scoped check follows because High findings
were open.

## Final scoped check of fix round 2 (commit `03604d5`): NOT APPROVED, two narrow High findings

BR2-1 to BR2-4 and BR2-7 are CLOSED, the six surviving mutations are now killed, and the named
exceptions hold (a real use of the word in the excepted file is still refused in ten forms; an
entry is not applied when the lexer refuses the file; a stale or forbidden entry fails). 26 of 30
new mutations are caught.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| BR3-1 | High | In a CommonJS file `require` can be reached as `arguments[1]` (`const load = arguments[1]; module.exports = load("../services/owner/...")` in `src/receptionist/x.cjs` passes lint, is not type-checked, and passes the check) | Closed at the root: under `src/` the only source extension allowed is `.ts`. A `.cjs`, `.cts`, `.mjs`, `.mts`, `.js`, `.jsx` or `.tsx` file there is a layout violation. The tree is TypeScript modules only (on the kernel branch today: 261 `.ts` files, 7 `.json`, 6 `.sql`), so nothing legitimate is refused, and the CommonJS and JSX special cases stop mattering |
| BR3-2 | High | `binding` counts only in a file that names `process`, so `import proc from "node:process"` re-exported under another name and then `.binding` in a second file passes | Fix: `binding` counts wherever it is a property name in the printed output, and anywhere in a file that names `process` |
| BR3-3 | Low | The message for a file in a public folder advises asking for an exception the table may never grant there | Fix the message |
| BR3-4 | Low | The "excepted file is gone" check is skipped when `package.json` has no name | Fix: compare the project root with the checker's own root instead of the package name |
| BR3-5 | Low | When the lexer refuses the excepted file the entry is reported as stale although the cause is the refusal | Fix the message |
| BR3-6 | Low | `docs/architecture.md` understates the limit: names built from constants esbuild does not fold are missed too | Fix the document with the reviewer's precise statement |

Test gaps to close: a non-ASCII letter before a word (the `charset` option); a cycle of three
files; the `require` exemption's kind.

**The registered limit, as the reviewer states it and as it goes into `docs/limitations.md`:** a
code-loading word is caught only when it appears whole in esbuild's printed text (folded chains
of string literals, templates without substitutions, enum constants, decoded escapes) or as a
literal computed name the lexer reads. Not caught: a name assembled at run time, including from
constants esbuild does not fold (template substitutions, `String.raw`, variables, `.join`,
`.slice`, `fromCharCode`); values reached by reflection that lists properties without naming
them; run-time registries, process flags, loader hooks, and packages changed after install.
D-030's run-time control exists for exactly that.

Fail-closed false positives now refused in a public file, for the record: a class method named
`eval`; `a.constructor === b.constructor`; a string or pattern containing "Function"; a key
named `require`; the sentence "We require a deposit"; "not binding" in a file that reads
`process.env`. Each message names the word, quotes the text around it and says to move or
rewrite it.

This was the third review of this lane. There is no fourth: a last small round fixes the table
above, and the coordinator runs the reviewer's BR3-1 and BR3-2 fixtures against it.
