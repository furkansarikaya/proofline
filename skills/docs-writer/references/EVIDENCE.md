# What the evidence script checks

`scripts/check-docs.mjs` reads documents and the project. It runs only `git ls-files`, to learn which files git counts. Output: `doc:line: <kind> not found: <claim>`; exit 1 when any line prints.

| Claim | Found in the document as | Counts as present when |
|---|---|---|
| link | `[text](target)` with a relative or root-relative target | the file exists and git counts it (see below); for `#anchor` on a Markdown file, a heading with that slug exists |
| path | a code span with a `/` or a known extension, or a path word of a command | the file or directory exists, relative to the project root or to the document, and git counts it (see below); a bare file name matches a counted file of that name anywhere |
| flag | `--name` in a code span, a command or a fenced shell line | the text occurs in a counted non-Markdown source file |
| subcommand | `proofline <word>` or `./bin/<tool> <word>` | the word occurs in a file under `bin/`, or in `skills/<tool>/SKILL.md` |
| config key | a dotted `a.b.c` code span whose first segment is a top-level key of a `config.yaml` | the full key path exists in that file |

Inside a git work tree a path claim is satisfied only by a file tracked by git or a new file git does not ignore (`git ls-files --cached --others --exclude-standard`); a directory counts when it holds such a file. Build output, caches and scratch files that git ignores never satisfy a claim, so every checkout prints the same findings for the same content. The files of a submodule are read from its folder (its parent's git lists only the submodule itself). Outside a git work tree, or in a folder git lists no file in (one its work tree ignores), every file in the folder counts, and one output line says that ignored files could not be told apart.

Not checked: prose, examples with placeholders (`<name>`, `{id}`, `*`), absolute URLs, paths that start with `/` or `~`, and a path without extension or trailing slash unless its first segment is a top-level entry of the project.

A finding is real until you looked for the claim another way (a renamed file, a generated file, a flag parsed by a library). If it exists, say where in the report and leave the document unchanged. Otherwise fix the document, or the code when the code is wrong.
