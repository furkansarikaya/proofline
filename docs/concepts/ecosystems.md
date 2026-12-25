# Ecosystems and project layout

This page explains how proofline finds the build, test and lint commands of a project and what it supports for each of ten ecosystems, for users who set up a project and for contributors who add an ecosystem. proofline never assumes or imposes a folder layout (A173). A solution at the root, a project three folders down, several projects side by side and a monorepo with workspaces are all equal. What it knows about each language lives in one file, `control-plane/agents/ecosystems.json` (installed as `.agents/ecosystems.json`), and every script reads that file.

## What proofline does with it

- **Command discovery** (`proofline init`, `proofline doctor`): fills `commands.build`, `commands.test` and `commands.lint` in `.agents/config.yaml` from the project's own files; a key may hold several commands (A176). When a key is still empty, `proofline doctor --commands` proves each discovered command by one run and proposes them in one question; `--apply-commands` writes the proven ones after your yes, and a command that did not pass is never written (A200). `commands.lint: none` records that the project has no lint on purpose: it is never proposed, never run, and the empty-lint warning of the batch summary and of the freeze is not printed (A366).
- **Runtime versions** (`proofline doctor`, the verify-proof `## Runtime` lines): the local runtime next to the version the project's CI specifies.
- **Risky paths and dependency manifests** (A174): `review.risky_paths` and the `dependencies` risk signal add the manifests, locks, package-source settings and build-changing files of every ecosystem at read time; the exploit-proof manifest diff classifies and reads them. `config.yaml` keeps only what is specific to the project.
- **Design drift, benchmark detection and native UI** (A174): design-sync lists the manifests and project directories, `probe_performance` and visual-proof's native detection read the `benchmark` and `native_ui` markers.
- **Test-output classes** (A175): tdd-proof's `classify-red.mjs` reads `test_output`, whose every entry names a runner and the real run or document behind it.

The [ecosystem matrix](#ecosystem-matrix) says, per ecosystem and touch point, what is supported and how it was checked.

## Command discovery

The commands are read from the project's own truth, in this order:

1. the declared scripts at the root (`package.json`, `composer.json`);
2. a `Makefile`, `justfile` or `Taskfile`;
3. the build files of each ecosystem at the root;
4. the same for a single nested project per ecosystem;
5. CI configuration, then the README (a lint line such as `dotnet format ... --verify-no-changes` counts).

Steps 1, 3 and 4 add one command per ecosystem, so a root .NET solution and a nested npm app give a list. A command that covers the whole repository (steps 2 and 5) is first-writer-wins per kind and then the only candidate of that kind: no ecosystem adds to a kind a `Makefile` `test:` target wrote. A guessed command never enters the config unproven (`proofline init --verify-commands` trial-runs it). When the target is ambiguous no command is proposed at all: zero or several candidates give no candidate, never a command that would fail (for example `dotnet build` with two solutions in the folder, `MSB1011`, or with only nested projects, `MSB1003`). Empty commands are handled by the existing 0.0.5 flow: the run that proves a command asks you once, after cleanup, to write it into the config.

How a target is chosen:

- The search has no depth limit. Build output, dependency and tool folders (`bin`, `obj`, `build`, `dist`, `target`, `node_modules`, `vendor`, `.venv`, `artifacts`, `.git`, ... and each ecosystem's own) are not entered. More than 1000 marker files count as "unknown": nothing nested is proposed.
- A workspace root (`pnpm-workspace.yaml`, `package.json` with `workspaces`, `turbo.json`, `nx.json`, `lerna.json`, `rush.json`, `go.work`, a Cargo `[workspace]`, a Maven `<modules>`, a Gradle `settings.gradle` with `include`, a uv workspace, a Dart workspace) stands for its members: they are not candidates of their own.
- The root wins: a project or workspace at the root is the target and is run bare (`cargo test`). Otherwise exactly one outermost nested project is the target and the command is fully targeted (`cargo test --manifest-path core/Cargo.toml`, `npm --prefix web test`, `go -C svc test ./...`). Two or more: no candidate for that ecosystem (`init` says which one and why).
- This is decided per ecosystem: a root project no longer hides a nested project of another ecosystem (a root `Cargo.toml` and a nested `web/package.json` give `cargo build` and `npm --prefix web run build`).
- A path with a space or an unusual character is never a candidate (commands are stored unquoted).

.NET is the one ecosystem whose target is a file. The order is root solutions, root projects, nested solutions, nested projects; the first group with candidates decides, exactly one candidate is used and several are ambiguous. `.slnx` and `.sln` are solutions; a `.sln` beside a same-name `.slnx` is a legacy copy and ignored; `*.csproj`, `*.fsproj` and `*.vbproj` are projects.

| Layout | build | test | lint |
|---|---|---|---|
| `App.slnx` and `src/Api/Api.csproj` | `dotnet build App.slnx` | `dotnet test App.slnx` | |
| `App.slnx` and `App.sln` | `dotnet build App.slnx` | `dotnet test App.slnx` | |
| `App.sln` and `Other.sln` | none | none | |
| only `src/Api/Api.csproj` | `dotnet build src/Api/Api.csproj` | `dotnet test src/Api/Api.csproj` | |
| `src/A/A.csproj` and `tests/B/B.csproj` | none | none | |
| `Lib.fsproj` at the root | `dotnet build` | `dotnet test` | |
| any of the above and a root `.editorconfig` | | | `dotnet format <target> --verify-no-changes` |
| `App.slnx` and `web/package.json` (with `build` and `test` scripts) | `dotnet build App.slnx` and `npm --prefix web run build` (a list) | `dotnet test App.slnx` and `npm --prefix web test` (a list) | |
| a `Makefile` with a `test:` target and only `src/Api/Api.csproj` | `dotnet build src/Api/Api.csproj` | `make test` | |
| `a/go.mod` and `b/go.mod` | none (the run asks once) | none | none |
| only `web/package.json` (with scripts) | `npm --prefix web run build` | `npm --prefix web test` | |
| only `core/Cargo.toml` | `cargo build --manifest-path core/Cargo.toml` | `cargo test --manifest-path core/Cargo.toml` | |
| only `svc/go.mod` | `go -C svc build ./...` | `go -C svc test ./...` | `go -C svc vet ./...` |
| `go.work` without a root `go.mod` | none | none | none |

Known limits: for the MTP mode of `dotnet test` (.NET 10) discovery proposes `--solution` or `--project` in front of the target (A280), but only when the root `global.json` has `"test": {"runner": "Microsoft.Testing.Platform"}`; csproj properties and the `DOTNET_TEST_RUNNER` variable are not evidence, and a `global.json` with comments is read as non-MTP, which keeps `dotnet test <target>`; the trial run of `--verify-commands` drops a command that fails, and only that item of a list. Ruby has no targeted form (Bundler needs the project folder as the working directory), so a nested Ruby project gets no candidate. Dart and Flutter test commands have no targeted form either. A second project of the same ecosystem gets no command. Discovery is Node and costs about 0.04 ms per nested marker file on top of a fixed start-up of about 105 ms (median of 5 warm runs of `proofline-core cli discover`: 104 ms with no nested project, 114 ms with 200, 145 ms with 999; measured on macOS arm64, 2026-11-15).

### Several commands per key

A project with more than one stack needs more than one build and test command. `commands.build`, `commands.test` and `commands.lint` take one command (a scalar, as before) or a block list:

```yaml
commands:
  build:
    - dotnet build App.slnx
    - npm --prefix web run build
  test:
    - dotnet test App.slnx
    - npm --prefix web test
```

- One reader serves every consumer: `cmds` of the config reader in the Node core (`core/config.mjs`, behind `cli config cmds`); `agent.sh config-get commands.build` (the launcher starts the core) prints the items one per line.
- `agent.sh config-check` rejects a value together with a list, an empty item, a duplicate item, an inline list (`[a, b]`; a command may start with a bracket) and a list under `install` or `secret_scan`.
- The build record and the verify re-run run every command of a key even when an earlier one fails, and report each as `build[2/3]` with its exit code, its output tail and a `failed:` line. A key that failed still stops the next key (a failed build stops the tests).
- `init` writes a list when discovery found several commands; `init --verify-commands` drops the failing item and keeps the others.

## Runtime versions

`runtime-versions.mjs` reads the root first, then the same files in nested folders (pruned like above, at most `version_scan_depth` = 6 levels, at most 400 files). A .NET project is present when `global.json`, `*.slnx`, `*.sln`, `*.csproj`, `*.fsproj` or `*.vbproj` exists at the root or nested; a project only under `obj/` or `bin/` is ignored. A `dotnet-version` in a workflow that differs from the local SDK is still reported as `mismatch`. The runtimes are node, dotnet, go, python, java, rust, php, ruby, swift and dart.

## Ecosystem matrix

What is supported for each ecosystem at each touch point, and how that was checked. Nothing below is claimed beyond what its check shows.

**Support** is `supported`, `partial` (the note says what is missing) or `not supported`. **Checked by**:

- `real tool`: a captured run of the real tool on the maintainer's machine (2026-10-25, macOS arm64). For test output the run is a fixture in `tests/skills/fixtures/tdd-proof-output` whose header names tool, version, command and exit code.
- `docs`: the tool's own documentation or source (the tool was not installed); the URL is the `evidence` of the entry in `ecosystems.json`.
- `code reading only`: the logic was read and exercised with hand-written project layouts and file samples in `tests/`; no real tool of that ecosystem was run for it.

Real runners captured: node:test (Node.js 24.14.1), bun test 1.2.8, vitest 5.0.1, jest 29.7.0 (Node.js 24.14.1, 2026-11-15), tsc 5.9.3, unittest (Python 3.12.3), pytest 9.2.0 (Python 3.12.3, 2026-11-15), go test (go 1.27.1), Minitest 6.0.0 and test-unit 3.7.5 (Ruby 4.0.7), swift test (Apple Swift 6.4, XCTest and Swift Testing), and the .NET SDK 10.0.402 with xunit.v3, xunit 2, NUnit and MSTest 3 and 4 in VSTest and Microsoft.Testing.Platform modes. Documentation only: mocha, Maven, Gradle, JUnit, cargo, PHPUnit, RSpec, dart and flutter test. The facts behind the test-output rows are in `skills/tdd-proof/references/RED.md` ("Evidence behind the patterns" and "Not covered").

Rows common to all ecosystems: **Design-sync manifests** means `design-sync.mjs --reverse system` lists every file matching the ecosystem's `manifests` (the same list as the dependency row) and every directory holding a project file at any depth. **Multiple commands** means discovery adds one command per ecosystem (A176), so two ecosystems give a list and a second project of the same ecosystem gives no command.

### npm (npm, pnpm, yarn, bun, workspaces, turbo, nx)

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | supported | code reading only | root `build`, `test`, `lint` scripts run with the manager the lock file names (`pnpm-lock.yaml`, `yarn.lock`, `bun.lock`/`bun.lockb`, else npm); nested `npm --prefix`, `pnpm --dir`, `yarn --cwd`, `bun --cwd`. `pnpm-workspace.yaml`, `workspaces`, `turbo.json`, `nx.json`, `lerna.json` and `rush.json` mark a workspace root that stands for its members; its scripts are used, no `turbo run` or `nx` command is derived. The default `no test specified` script is skipped |
| Runtime versions | supported | local version: real tool (node 24.14.1); CI-side sources: code reading only | `.nvmrc`, `.node-version`, `.tool-versions`, `engines.node`, Volta, workflow `node-version`, `.gitlab-ci.yml` image |
| Risky paths | supported | code reading only | `package.json`, `pnpm-workspace.yaml`, the five lock files, `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pnpmfile.cjs`, `bunfig.toml`, `turbo.json`, `nx.json`, `lerna.json`, `rush.json` |
| Dependency manifests | partial | code reading only | `package.json` (dependencies, overrides, resolutions, bundled, install hooks, catalogs), `pnpm-workspace.yaml`, registries of `.npmrc`, `.yarnrc.yml`, `bunfig.toml` as `index:<host>`; `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml` are read; `bun.lock` and `bun.lockb` are listed unparsed (confidence `low`) |
| Test-output classification | supported (node:test, bun test, vitest, jest, tsc), partial (mocha) | real tool for node:test, bun, vitest, jest 29.7.0, tsc; docs for mocha | jest 29.7.0 (assertion, `No tests found`, missing module, syntax error: `npm-jest-*`; not captured: `-t` selecting nothing, watch mode, multi-project); mocha has only `No test files found`; its assertion text and exit codes are not covered. `tsc` compile exit 2, vitest no-tests exit 1, node:test and bun no-tests exit 0 |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | a script `bench`, `benchmark` or `perf*` in any tracked `package.json`; `benchmark`, `tinybench` or `mitata` in `package.json` |
| Native UI detection | supported | code reading only | `react-native`, `electron` (`package.json`), `tauri.conf.json(5)`; Electron and Tauri with a web entry are measured as web |
| Multiple commands | supported | code reading only | |

### Python (pip, Poetry, uv, PDM, Hatch)

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | `pytest` only when pytest is named in `pyproject.toml`, `pytest.ini` or `setup.cfg`, or a `tests` folder sits beside one of them; `ruff check .` only with `[tool.ruff]` or `ruff.toml`; no build command. `uv.lock`, `poetry.lock`, `pdm.lock` add the `uv run`, `poetry run`, `pdm run` prefix; pip and Hatch run the bare command. A uv workspace root stands for its members. A project that neither names pytest nor has a `tests` folder beside one of those files gets no test command |
| Runtime versions | supported | local version: real tool (Python 3.12.3); CI-side sources: code reading only | `.python-version`, `requires-python`, Pipfile `python_version`, `runtime.txt`, `.tool-versions`, workflow, image |
| Risky paths | supported | code reading only | requirements, constraints, `pyproject.toml`, `hatch.toml`, `setup.py`, `setup.cfg`, `Pipfile`, `environment.yml`; `poetry.lock`, `uv.lock`, `pdm.lock`, `Pipfile.lock`; `pip.conf`, `pip.ini`, `.pypirc`, `.condarc`, `uv.toml`, `pdm.toml`, `poetry.toml`; `tox.ini`, `noxfile.py` |
| Dependency manifests | partial | code reading only | requirements files (also `-r` / `-c` includes), `pyproject.toml` (PEP 621, dependency groups, Poetry, uv, PDM, Hatch environments, Flit, build requirements), `hatch.toml`, `Pipfile`, `setup.cfg`, conda `environment.yml`; `setup.py` list literals only (a computed list is `partial`); package sources as `index:<host>`; the four lock files |
| Test-output classification | supported (unittest, pytest) | real tool for unittest and pytest 9.2.0 (2026-11-15) | pytest: assertion (exit 1), no test collected and `-k` selecting nothing (exit 5; the `-k` run prints `collected 1 item / 1 deselected / 0 selected`, no `no tests ran`), import error and syntax error at collection (exit 2, `Interrupted: 1 error during collection`), missing fixture (exit 1, `ERROR at setup of`); fixtures `python-pytest-*`; not captured: pytest xfail and skip, plugins and xdist, Jest `-t` selecting nothing, watch mode and multi-project setups |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `pytest-benchmark` or `pyperf` in a manifest; `asv.conf.json` |
| Native UI detection | not supported | code reading only | the definition has no markers for a Python UI toolkit |
| Multiple commands | supported | code reading only | |

### Go (including go.work)

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | supported | code reading only | `go build ./...`, `go test ./...`, `go vet ./...`; nested `go -C <dir>`. A `go.work` that lists members (`use`) gives `go build ./svc/api/... ./svc/worker/...` from the list ([workspaces](#workspaces)); an empty or missing list gives no command without a root `go.mod` |
| Runtime versions | supported | local version: real tool (go 1.27.1); CI-side sources: code reading only | `go` line of `go.mod` and `go.work` (a minimum), workflow, `.tool-versions`, image |
| Risky paths | supported | code reading only | `go.mod`, `go.work`, `go.sum`, `go.work.sum` |
| Dependency manifests | supported | code reading only | `go.mod` and `go.work` (require, replace), `go.sum`, `go.work.sum` |
| Test-output classification | supported | real tool (go 1.27.1) | `[no test files]`, `[no tests to run]` (exit 0, cancelled by `unless` when another package ran), `[build failed]`, `[setup failed]`, `--- FAIL` with `_test.go:N:` |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `func Benchmark` in a `*_test.go` file |
| Native UI detection | not supported | code reading only | no markers |
| Multiple commands | supported | code reading only | |

### JVM (Maven multi-module, Gradle with version catalog, Kotlin)

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | `mvn -B package` / `mvn -B test`; Gradle `./gradlew` when the wrapper exists in the project, else `gradle`; nested `mvn -B -f <dir>/pom.xml`, `gradle -p <dir>`. A Maven `<modules>` root and a Gradle `settings.gradle(.kts)` with `include` stand for their modules. Kotlin is built by Gradle, so it has no command of its own. No lint command |
| Runtime versions | supported | local version: code reading only (no recorded run for java); CI-side sources: code reading only | `.java-version`, `.sdkmanrc`, `.tool-versions`, `java.version` / `maven.compiler.*` / `release` in `pom.xml`, `JavaLanguageVersion.of(N)` in `build.gradle(.kts)`, workflow |
| Risky paths | supported | code reading only | `pom.xml`, `*.gradle(.kts)`, `*.versions.toml`, `gradle.properties`, `*.sbt`, `settings.xml`, `.mvn/*`, `gradle-wrapper.properties`, `gradle.lockfile`, `gradlew`, `mvnw`, `buildSrc`, `build-logic` |
| Dependency manifests | partial | code reading only | `pom.xml` (dependencies, plugins, parent, extensions), Gradle configurations, `plugins {}`, version catalogs, `*.sbt`; repositories and the wrapper `distributionUrl` as sources. A Maven property from a parent or BOM, a Gradle variable or `libs.*` reference and `gradle.properties` version properties are `partial` (confidence at most `medium`) |
| Test-output classification | partial | docs | Maven surefire, Gradle test, JUnit 4 and 5 text; Maven and Gradle exit codes and the Kotlin compiler's `e:` lines are not covered |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `jmh`, `kotlinx-benchmark` in `pom.xml`, Gradle files, version catalogs, `*.sbt` |
| Native UI detection | partial | code reading only | Android only: the Android Gradle plugin or `AndroidManifest.xml` |
| Multiple commands | supported | code reading only | |

### Cargo

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | supported | code reading only | `cargo build`, `cargo test`, `cargo clippy`; nested `--manifest-path <dir>/Cargo.toml`; a `[workspace]` root stands for its members |
| Runtime versions | supported | code reading only | `rustc` was not installed on the machine: `rust-toolchain`, `rust-toolchain.toml` `channel`, `rust-version` (a minimum), `.tool-versions` |
| Risky paths | supported | code reading only | `Cargo.toml`, `Cargo.lock`, `.cargo/config(.toml)`, `build.rs`, `rust-toolchain(.toml)`, `deny.toml` |
| Dependency manifests | supported | code reading only | dependencies, dev, build, target, workspace, `[patch]`, `[replace]`; `.cargo/config.toml` sources and registries |
| Test-output classification | supported | docs | `running 0 tests` (every target, cancelled by `unless`), `could not compile`, `error[E...]`, ``assertion `left == right` failed``; exit 0 and 101 from the cargo manual |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | a `benches` folder beside a crate; `criterion`, `divan`, `iai`, `iai-callgrind` in `Cargo.toml` |
| Native UI detection | partial | code reading only | the `egui`, `eframe`, `iced` and `slint` crates, as desktop |
| Multiple commands | supported | code reading only | |

### .NET (sln, slnx, csproj, fsproj, vbproj, MAUI)

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | supported | code reading only | the target is a file: root solutions, root projects, nested solutions, nested projects; `.slnx` before a same-name `.sln`; exactly one candidate or none. When the root `global.json` has `test.runner` = `Microsoft.Testing.Platform` (the MTP mode of `dotnet test`, .NET 10 SDK) the test target is named `dotnet test --solution X.slnx` / `--solution X.sln` for a solution and `dotnet test --project X.csproj` for a project; without it, or with a `global.json` that is not valid JSON, the form stays `dotnet test X`. The project properties `TestingPlatformDotnetTestSupport` and `UseMicrosoftTestingPlatformRunner` do not select that mode (the first is the legacy VSTest-mode bridge, where the old form is right), and the .NET 11 `DOTNET_TEST_RUNNER` variable is not read. The failure it avoids (`MSB1003` without a project in the folder) was captured with the SDK. `dotnet format <target> --verify-no-changes` needs a root `.editorconfig` |
| Runtime versions | supported | local version: code reading only (no recorded run for dotnet); CI-side sources: code reading only | `global.json` `sdk.version`, workflow `dotnet-version`, `.tool-versions`; a project only under `obj/` or `bin/` is ignored |
| Risky paths | supported | code reading only | project files, `*.props`, `*.targets`, `packages.config`, `paket.*`, `global.json`, `.config/dotnet-tools.json`, `NuGet.config`, `Directory.Build.rsp`, `*.sln`, `*.slnx`, `packages.lock.json` |
| Dependency manifests | supported | code reading only | project files, `Directory.Build.props/targets`, `Directory.Packages.props`, any props/targets, `packages.config`, `paket.dependencies`, tool manifest, `global.json` `msbuild-sdks`; `NuGet.config` sources. An MSBuild property defined elsewhere is `partial` |
| Test-output classification | supported | real tool (.NET SDK 10.0.402: xunit.v3 3.2.2 and 4.0.2, xunit 2.9.3, NUnit 5.0.0, MSTest 3.11.1 and 4.5.1; VSTest and MTP) | VSTest exits 0 when nothing ran, also when `--filter` matches nothing; Microsoft.Testing.Platform exits 8 for zero tests and 2 for a failing test; an MTP project without `global.json` `test.runner` fails to build (`compile`); a test host crash is `unknown` under MTP (`dotnet-nunit-mtp-host-crash.txt`) and `compile` under VSTest (`Test Run Aborted`, `dotnet-nunit-vstest-host-crash.txt`). `Assert.Fail("message")` and an exception inside a test were not captured and are not classed as an assertion |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `BenchmarkDotNet` in project files, props, targets, `packages.config`, paket files |
| Native UI detection | partial | code reading only | MAUI (`<UseMaui>true</UseMaui>`; `false` is not MAUI) in a project file or `Directory.Build.props`; WPF, WinForms, WinUI, Avalonia and Uno as desktop. visual-proof runs no `dotnet` command: MAUI is measured only through the project's own Maestro flows against a booted emulator or simulator, else UNSUPPORTED |
| Multiple commands | supported | code reading only | |

### PHP

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | `composer build`, `composer test`, `composer lint` only when `composer.json` declares that script; `vendor/bin/phpunit` when `phpunit.xml(.dist)` exists; nested `composer --working-dir=<dir>` |
| Runtime versions | supported | code reading only | `php` was not installed on the machine: `.php-version`, `composer.json` `require.php`, workflow, `.tool-versions`, image |
| Risky paths | supported | code reading only | `composer.json`, `composer.lock`, `auth.json` |
| Dependency manifests | supported | code reading only | `require`, `require-dev`, install hooks, `repositories` as sources; `composer.lock` |
| Test-output classification | partial | docs | PHPUnit `No tests executed!`, `Failed asserting that`, `Parse error: syntax error`; Pest and PHP exit 255 for a parse error are not covered |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `phpbench` in `composer.json`; `phpbench.json` |
| Native UI detection | not supported | code reading only | no markers |
| Multiple commands | supported | code reading only | |

### Ruby

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | `bundle exec rspec` (a `spec` folder), `bundle exec rake test` (`Rakefile` and a `test` folder), `bundle exec rubocop` (`.rubocop.yml`); no build command. Root only: Bundler needs the project folder as the working directory, so Ruby below the root gives no candidate |
| Runtime versions | supported | local version: real tool (ruby 4.0.7); CI-side sources: code reading only | `.ruby-version`, `Gemfile` `ruby`, workflow, `.tool-versions`, image |
| Risky paths | supported | code reading only | `Gemfile`, `*.gemspec`, `Gemfile.lock`, `.bundle/config`, `Rakefile` |
| Dependency manifests | supported | code reading only | gems, `plugin`, `source` of the `Gemfile`; `*.gemspec`; `Gemfile.lock` |
| Test-output classification | supported (Minitest, test-unit), partial (RSpec) | real tool for Minitest 6.0.0 and test-unit 3.7.5; docs for RSpec | Minitest `0 runs, 0 assertions` exits 0, `Nothing ran for filter` exits 1; test-unit prints nothing at all when no test exists, so that is `unknown` |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | `benchmark-ips` in `Gemfile` or a gemspec |
| Native UI detection | not supported | code reading only | no markers |
| Multiple commands | supported | code reading only | |

### Swift

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | Swift Package Manager only: `swift build`, `swift test`, nested `--package-path <dir>`, `swiftlint lint` with `.swiftlint.yml`. An Xcode project without `Package.swift` gets no command |
| Runtime versions | supported | local version: real tool (Swift 6.4); CI-side sources: code reading only | `.swift-version`, the `swift-tools-version` comment (a minimum), workflow, `.tool-versions` |
| Risky paths | supported | code reading only | `Package.swift`, `Package@swift-*.swift`, `Podfile`, `*.podspec`, `Cartfile`, `Package.resolved`, `Podfile.lock`, `Cartfile.resolved` |
| Dependency manifests | supported | code reading only | `.package(url:|path:)`, Podfile, podspec, Cartfile; a non-default Podfile `source` |
| Test-output classification | supported | real tool (Apple Swift 6.4: XCTest and Swift Testing 2084) | `Executed 0 tests` with `Test run with 0 tests` is "nothing ran" (exit 0); the XCTest line alone is not, because Swift Testing tests may have run |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | a `Benchmarks` folder; `package-benchmark` in `Package.swift` |
| Native UI detection | partial | code reading only | `Package.swift` with `.iOS(` or `.macOS(`, `project.pbxproj` for iOS or macOS |
| Multiple commands | supported | code reading only | |

### Dart and Flutter

| Touch point | Support | Checked by | Notes |
|---|---|---|---|
| Command discovery | partial | code reading only | `flutter test` or `dart test` (a `test` folder; Flutter when `pubspec.yaml` has `sdk: flutter`), `flutter analyze` or `dart analyze`; no build command. A nested project gets no test command (no targeted form), only the analyze command. `workspace:` in `pubspec.yaml` and `melos.yaml` mark a workspace root |
| Runtime versions | partial | code reading only | `dart` was not installed on the machine: `pubspec.yaml` `sdk:` constraint and `.tool-versions`; the Flutter SDK version is not read |
| Risky paths | supported | code reading only | `pubspec.yaml`, `pubspec_overrides.yaml`, `pubspec.lock`, `melos.yaml`, `analysis_options.yaml` |
| Dependency manifests | supported | code reading only | `dependencies`, `dev_dependencies`, `dependency_overrides`; `pubspec.lock`; no package-source settings |
| Test-output classification | partial | docs | `dart test` exit 79 for no tests and 1 for a failure; `No tests were found.`, `Failed to load "<path>"`, `Expected: <5>` / `Actual: <4>`. `flutter test` exit codes and `dart test` compile exit codes are not covered |
| Design-sync manifests | supported | code reading only | |
| Benchmark detection | supported | code reading only | a `benchmark` folder; `benchmark_harness` in `pubspec.yaml` |
| Native UI detection | supported | code reading only | `pubspec.yaml` with the Flutter SDK; measured only through the project's own Flutter integration or golden tests |
| Multiple commands | supported | code reading only | |

### Not supported or unverified

Left out of the definition because neither a run nor a document backs them (a run that shows one is classed `unknown`, never RED): Pest (no pattern of its own); PHP exit code 255 for a parse error; Maven and Gradle exit codes; the Kotlin compiler's `e:` lines; mocha assertion text and exit codes; `flutter test` exit codes; pytest collection errors (`Interrupted: n errors during collection`); `dart test` compile exit codes.

Not supported or limited by design:

- **Ruby below the root and nested Dart or Flutter tests have no targeted command form**, so discovery gives no candidate for them; the run asks you once.
- **A second project of the same ecosystem** gets no command (several targets are ambiguous); a workspace root is the way to name them.
- **A repository with more than 1000 marker files** counts as unknown and proposes nothing nested (checked 2026-11-15: 1000 markers still propose `npm --prefix web ...`, 1001 propose nothing); the cost of the search is small (see Known limits above for the measured figures).
- **MAUI is measured only through the project's own Maestro flows**; without one the visual check is UNSUPPORTED, never a pass.
- **A missing `.agents/ecosystems.json`** makes `classify` and `pipeline` print one warning line and `proofline doctor` FAIL (A174, A245): without it the risky-path lists fall back to `config.yaml` alone and the benchmark probe reports nothing.
- **Runtime versions:** the local version was read from the real tool only for node, Python, go, ruby and swift (`runtime-versions.mjs` run on the maintainer's machine, 2026-10-25); for java and dotnet no run is recorded in the repository, and for Rust, PHP and Dart the tool was missing, so their extraction patterns are code reading only. The CI-side sources of every runtime are code reading only.
- **Qt** desktop projects are matched in `native.mjs`, not in the definition (there is no C or C++ ecosystem).

## Workspaces

A workspace root stands for its members: the root is the target and the members are not run one by one. When the workspace file lists its members, the command is built from that list. Both halves are data in `ecosystems.json`: `workspace_roots[].members` says which file is read and how its lines are parsed, and a command rule with `workspace` (bare) and `at_workspace` (targeted at a nested workspace) is the template; `{members}` is the member list, each member written with `members.format`. `core/discover.mjs` (members and rule) only reads this; it holds no knowledge of any ecosystem.

Example, Go: `go.work` with `use (` ... `)` and `use ./tools` gives `go build ./svc/api/... ./svc/worker/... ./tools/...` (and `go test`, `go vet`); a `go.work` without a root `go.mod` therefore gives a command too. A rule with `workspace` comes before the ordinary rules, so a workspace with members wins over `go build ./...`, which would build only the root module. A member that is not a safe path (a space, a quote, `$`, a backtick or a leading dash) gives no workspace command, and the ordinary rules apply. A workspace file without a `members` definition, or with an empty list, behaves as before.

The other ecosystems keep the earlier mechanism: a workspace root (`workspace_roots` without `members`) runs the ordinary bare command (npm, pnpm, yarn, Cargo, uv, Maven, Gradle, Dart); their tools already treat the root as the whole workspace, and a list of members would change the command. .NET has no workspace file: its solution file is the target.

### No ecosystem code

Shared scripts (`bin/`, `control-plane/agents/scripts`, the git hooks, the adapters' hooks, `skills/*/scripts`) never branch on an ecosystem id. `tests/shared/check-static.mjs` reads the ids from `ecosystems.json` and fails on a case arm or a comparison that names one. A line that names an interpreter or a tool and not an ecosystem carries a comment line `# eco-ok: <why>` directly above it.

## The definition file

`ecosystems.json` has `global` (prune dirs, scan limits, ecosystem-independent risky paths, the CI line patterns) and `ecosystems`, one object each. Adding an ecosystem is adding one object; regenerate the flat copy with `node control-plane/agents/ecosystems.mjs write`. Per ecosystem:

| Key | Meaning |
|---|---|
| `id`, `name` | the id other checks use (`npm`, `python`, `go`, `jvm`, `cargo`, `dotnet`, `php`, `ruby`, `swift`, `dart`) and a title |
| `prune` | folders this ecosystem never enters, on top of `global.prune` |
| `project_files`, `manifests`, `locks`, `settings` | globs: files that make a folder a project; every file that declares dependencies or build inputs; lock files; package-source settings (`.npmrc`, `NuGet.config`, `pip.conf`, `.cargo/config.toml`, `settings.xml`). A473: a scope path that a `manifests` or `solution_files` entry of an ecosystem the project has matches asks for no RED or GREEN (read from the main tree's trusted copy only; named in a `note:` line; still reviewed and built) |
| `workspace_roots` | `{file, contains, members}`: a file (and an optional line pattern) that makes a folder a workspace root. `members` (optional) says how the file lists its members: `single_prefix` (a line outside a block is a member once this pattern is removed), `block_open`, `block_close` and `block_item_prefix` (the lines of a block), `comment` (starts a comment) and `format` (how one member is written into a command, `{member}`); see [workspaces](#workspaces) |
| `solution_files`, `units` | solution globs; how the target is chosen (`target` dir or file, `bare`, `stages`, `legacy` twins) |
| `runtime`, `version_files` | the runtime name, how many version components are compared, presence globs, how the local version is read (`local.commands`, `extract`, `group`; optional `local.installed` `{commands, extract, group}`: when no version command answers but this one does, the tool is installed without the version the project asks for: its output lines are the installed versions, local is the highest, status is `match` only if one satisfies the spec, and the line ends with `installed=` and the comma-separated list; dotnet uses `dotnet --list-sdks`); the ordered sources of the CI-specified version |
| `risky_paths` | extra paths that must never be reviewed as small: build-changing files (`Directory.Build.rsp`, `build.rs`, `rust-toolchain.toml`, `gradlew`, `Rakefile`, ...). The full risky set is these plus `manifests`, `locks` and `settings` plus `global.risky_paths`. Read at read time from `.agents/ecosystems.json` (A174, A245); `config.yaml` adds only project-specific globs |
| `migration_paths`, `migration_files`, `generated_paths` | optional (A455), three sets. `migration_paths` (also `global`), WIDE, adds a review: the ecosystem's migration folders and files (`jvm`: `**/db/changelog/**`; `global`: `**/Migrations/**`, `**/Migration/**`, the case variants of the config's folders), added at read time to the signal whose check is `migration` and to the risky set. `migration_files` (also `global`), NARROW, removes the test demand: the file shapes a migration tool writes into its own folder, as `/source/flags` regular expressions on the whole path (EF Core `Migrations/<14 digits>_*.cs`, Rails `db/migrate/<n>_*.rb`, Flyway `db/migration/V<v>__*.sql`, Django `migrations/<4 digits>_*.py`, SQL files directly in a `migrations` folder, ...): no RED/GREEN, no sibling-test lookup, not mutated, and the paths are printed (c-quoted when they hold a control character) at `handoff IMPLEMENTED`, `worker-evidence` and, after an implementer's DONE, `next`. `generated_paths`, NARROWEST: the files the tool writes beside a migration that nobody edits by hand (`dotnet`: `**/Migrations/*.Designer.cs`, `**/Migrations/*ModelSnapshot.cs`), the path kind `generated`: no test asked, not counted against `max_scope_paths`, refused to the Edit and Write tools while a run is open. The narrow sets are read from the main tree's trusted definition only (never a run worktree's copy); in a run worktree the sets that add a review are the union of that definition and the worktree's copy, so a copy can add and never remove |
| `commands` | `truth` (`scripts` or `tools`), `tools` (executables a CI or README line may start with), `ci_lint`, `runners`, and `build`, `test`, `lint` rules: `when` conditions (file and directory tests, `in` + `contains`, `script`, `root_json` + `json_path` + `json_equals` for a value in a JSON file at the project root, `target` for a regular expression the target must match), `run` (bare) and `at` (targeted, with `{dir}` or `{target}`); a rule with `workspace` and `at_workspace` (templates with `{members}`) applies only when the workspace file lists members |
| `audit` | the native dependency-audit tools of the ecosystem (A283), in the order they are offered: a list of `{tool, command}`; `tool` is the binary looked up on PATH, `command` the audit command offered as a candidate by the dependency diff of exploit-proof (`[]`: none known). Optional (a missing field means `[]`); when present it must be an array and each entry is validated (`command` one line, no control characters) |
| `benchmark`, `native_ui` | markers of a benchmark setup (script names, directories, a file pattern with a content marker, a dependency in a manifest, a config file) and of a native UI project (`file`, `contains`, `platform`, `kind`) |
| `install_command_prefixes` | Trusted install prefixes for GREEN chains. Matching is case-insensitive. Multiword entries match leading words, with leading command options supported before the subcommand. Single-word entries match bare commands or commands followed only by flags. Missing data disables GREEN segment matching. |
| `install_command_launchers` | Global launcher prefixes checked for wrapped install commands in standalone GREEN segments. |
| `restore` | optional (A495, A499): the offline probe, staged advisory check, default public source, metadata fields and restore of the approved packages: `program`, `args` (one `{file}`), `env` (`{root}` is the project root), the package-source files shown and bound to the approval (`config_files`, read with the other `config_*` patterns; a file they do not understand fully is reported as such), the file that keeps outside settings away (`neutral_file`, `neutral_text`), the throwaway project (`file`, `template` with `{packages}` and `{targets}`, `package_line`), the anchored grammars `package_name`, `package_version` and `target`, where a target is read (`target_line`, `target_inherited`, `target_default`), and the SDK version query and minimum for reading the local advisory configuration (`version_args` and `audit_version_min`), and the output patterns `vulnerable`, `advisory_code` and `failure`. Only `dotnet` has it; without it the packages are reported as unsupported |
| `command_env` | optional (A453): the environment variables that make the ecosystem's tools print English on a machine whose system language is not English (`dotnet`: `DOTNET_CLI_UI_LANGUAGE=en`). See [command environment](#command-environment-a453) |
| `test_output` | per class `no_tests`, `compile` and `assertion`, entries with `pattern`, `runner`, `source` (`captured`: a fixture in `tests/skills/fixtures/tdd-proof-output`; `docs`: the tool's documentation, with its URL as `evidence`, and a documented-format example in `tests/skills/fixtures/tdd-proof-output-docs`) and an optional `unless`; `exit_codes` per class, used only as a cross-check (A175). Optional (A456): `frames` (`start` and `end` line of the frame a runner prints around one failed test: the lines of a frame in which an assertion matches are the test's own message, so classes other than assertion are not read there), `passed` (the pass summary: class `passed`, RED was expected), `result_lines` (one per-test result line, `status` `passed` with the named groups `name` and `duration` and a `unit`, or `failed` with `name`; anchored, no backtracking, checked at load; read by the control plane from the trusted copy only, for its own GREEN rerun, the base measurement and the failing-test names) and `per_test_hint` (the option that makes the runner print those lines, named in a refusal) |
| `test_paths` | optional (A456): the test layouts of the ecosystem by its own convention, narrow because a test path loses demands (`dotnet`: `**/*.Tests/**`, `**/*.Tests.*/**`, `**/*.UnitTests/**`, `**/*.IntegrationTests/**`, `**/*.FunctionalTests/**`; `ruby`: `spec/**/*_spec.rb`, `spec/spec_helper.rb`, `spec/rails_helper.rb`, `spec/support/**`; `python`: `**/tests.py`, `conftest.py`, `**/tests/**/test_*.py`, `**/tests/**/*_test.py` (A473); `jvm`: `**/src/test/**` (A473), `**/src/integrationTest/**`, `**/src/testFixtures/**`; `go`: `**/testdata/**`; `swift`: `Tests/*Tests/**`; `npm`: `cypress/support/**`, `cypress/**/*.cy.*`, `e2e/**/*.page.*`, `cypress/**/*.page.*`; `dart`: `integration_test/**`), added to the generic test globs of the core's one test-path rule (`core/testpaths.mjs`) only for the ecosystems the project has; read from the main tree's trusted definition only. Every `test_output` pattern passes `unsafePattern` (no backtracking, no `^\s*` under the m flag), checked by `node ecosystems.mjs check`, the classifier and the core |

Glob and pattern dialects, the `when` keys and the flat format are written in the header of `ecosystems.json` and `ecosystems.mjs`.

The risk lists are read at read time: the core adds the ecosystem globs to `review.risky_paths`, to the signal whose check is `dependencies` and (A455) to the signal whose check is `migration`, so a new ecosystem or file kind reaches every project on `proofline upgrade` without a config edit and a user's `config.yaml` is never rewritten. One synthetic line, `risk.ecosystems.dependencies`, binds that set into `freeze.risk_sha256`; a run frozen before keeps the paths it was frozen with and still passes `verify-freeze`. The migration sets are not bound (like the risky and UI sets): they are read from the main tree's definition, which only `proofline upgrade` or the user writes; an upgrade during a run can change them for a frozen run (the signal set can only add a review; the exempted paths are printed), docs/limits.md A455.1. The exploit-proof manifest diff reads a project's own `.agents/ecosystems.json` in preference to its skill copy.

### Reading it

- **node:** `ecosystems.mjs` (`loadEcosystems`, `globToRegExp`, `matchesAny`, `isPruned`, `riskyPaths`, `classifyPath`, `toRegExp`, `validate`) and the command line `node ecosystems.mjs sync|check|validate|ids|risky|dependency|get`. The core reads the same data as flat rows (`core/ecodata.mjs`, a test pins that it equals `flatten`); there is no shell reader and no flat file since A245.
- **In a run worktree** (A458) the worktree's `.agents/ecosystems.json` is tracked content a task can change, so the core reads a key whose entries can remove or relax a demand (`browser_test`, `benchmark`, `advisory`, `restore`, `prune`, `worktree_deps`, `test_retry`, `migration_files`, `generated_paths`, `ui_exclude`, `command_env`, `install_command_prefixes`, `install_command_launchers`) from the main tree's definition only (`ecodata.ecosystemRows`, `commandenv.trustedDefinition`), and a key that only adds (the risky, dependency, UI, migration, security and wait-scan sets) from the union of both copies. A UI glob is read from the main tree's definition where a match explains a change away (`uiPathHitTrusted`) and from the union where it adds the visual signal. A change to the data made inside a run takes effect after its merge. `cli worktree-deps <MAIN> <DIR>` reads the definition of the main tree it names. Every reader is listed in decision A458, and ecodata.mjs is the one module that reads the file.
- **Skills** are installable alone, so a skill that uses the definition carries byte-identical copies of `scripts/ecosystems.mjs` and `references/ecosystems.json` (no skill carries a shell reader or the flat file; `runtime-versions.mjs` and `run-bench.mjs` read their own copy of `ecosystems.json` and never the project's `.agents/ecosystems.json`, because they start the version commands it names). `tests/shared/check-shared.mjs` compares them with `control-plane/agents/`, and runs `ecosystems.mjs check` on the control plane's definition.

## Command environment (A453)

`command_env` is added to every run of the project's own commands by the control plane (the build record's install, build and test, the trial runs of discovered commands, the plan-listed commands it runs itself, the re-run of an AC proof's command and the double run of new tests) and to the environment of every role runtime the dispatcher starts (Claude, Codex, a command template; a retry and a failover too), for each ecosystem whose project or solution files the project has. The command text in `config.yaml` is never rewritten, and a variable already set in your environment (or in the command text) is kept. A command that gets a `command_env` does not get the control plane's `LC_ALL=C`, and nothing is added while your own environment holds a C or POSIX locale (`LC_ALL`, `LC_MESSAGES` or `LANG`, any letter case). A name must be a user-interface language variable (upper case, ending in `_UI_LANGUAGE`, `_LANGUAGE`, `_LANG` or `_LOCALE`); `LANG`, `LANGUAGE`, `LC_*`, loader, path, git, runtime and proofline variables are refused by `ecosystems.mjs check` and left out by the core, so a changed copy of the definition (which `proofline doctor` also reports as not proofline's shipped copy) cannot inject them. The file read is the main tree's `.agents/ecosystems.json` (beside the trusted scripts; a run worktree's copy is never read), for the control plane, the dispatcher, doctor and `discover --verify` alike; when it is missing, not a regular file or not valid JSON, the running core's own copy. Accepted limits: [limits](../limits.md) row A453.1. The generic locale variables are not set for any ecosystem: no measurement on both macOS and Linux shows them safe. `proofline doctor` names what it adds. The control plane's own tool calls (git and the rest) keep `LC_ALL=C`.

## Worktree dependencies (A185)

`worktree_deps.folders` lists the git-ignored folders a package manager fills (`node_modules`, `vendor`, `vendor/bundle`) that a run worktree gets its own copy of; an ecosystem whose folder is not relocatable (virtual environments, `.dart_tool`, `obj`) or whose cache lives outside the project lists none. the worktree preparation of the Node core (`core/worktree.mjs`) reads it; nothing else knows the names. See [night mode](night-mode.md).

## Fast, deterministic tests (A273)

`fast_tests` is the data behind the rules tdd-proof gives the implementer before any test is written (issue 265): `fake_clock.status` (`supported` when the ecosystem has a standard or common fake-time facility, `unsupported` when it has none, then a small fake clock is written inside the test and nothing is installed), `fake_clock.facility` (the facility or the fallback), `sleep` (the names of the real-wait calls; for JavaScript and TypeScript also the blocking `Atomics.wait`, the helper names `sleepSync(`, `sleepMs(`, `waitSync(`, `busyWait(` and the busy-wait idioms `while (Date.now() <`, `>` and `-` and the `performance.now()` twins in exactly these spellings, A277 P2d; every name is a literal, no regular expression comes from data, and an entry that is not a non-empty string is refused with a message; `waitUntil`, spaced busy waits, a helper under another name, `Atomics['wait']` and `execSync('sleep ...')` are not found) and `clock_reads` (the names of the direct system-clock reads). `files` (A276) lists the source-file globs (`*.<extension>`) the scan applies the two name lists to. `test_markers` (A276) are regular expressions that say a file holds tests whatever its name (`describe(`, `[Fact]`, `func Test...`); `global.test_paths` are the folder and name globs that mark a test file for this scan (a wide set in the scan's own glob dialect: a file it names is scanned for waits as well, the safe side); the scan also takes every file the core's test-path rule calls test code (`core/testpaths.mjs`, A456). A file the scan cannot name a test by either is scanned for clock reads only. `node ecosystems.mjs check` requires all of them for every ecosystem. The text of the rules is [tdd-proof's FAST.md](../../skills/tdd-proof/references/FAST.md); no shared code branches on an ecosystem, adding one adds this object only. The scan that uses these lists is `core/waitscan.mjs` (`cli test-scan`, `agent.sh build-record <ID> scan`; A276); proofline's own tests are held to duration budgets in `tests/ci/test-budgets.json` and to a clock-read gate (A277, A296; see [testing](testing.md)).

Optional `test_budget_hints` data provides `container_libraries` (non-empty literal source signatures) and `integration_test_ms` (a suggested whole number above 10000). The plan-contract validator reads its bundled copy and checks files whose extensions match that ecosystem’s `fast_tests.files`. It reports the hint only when it exceeds the effective integration budget. Run `node control-plane/agents/ecosystems.mjs sync` after editing the canonical data.

## Skills specific to your ecosystem

proofline works alongside skills specific to your ecosystem. The gates verify the result regardless of which skill produced it.

## Retries in the project's own configuration (A275)

`global.security_paths` (A379) lists the path globs of security-relevant code that no ecosystem owns: approval, permission, guard, sandbox, login, session, token, password, credential and secret handling, parsing and deserializing input, sanitizing and escaping, process execution (`exec`, `spawn`, `shell`), network (`http`, `socket`) and upload. With the project's `review.risky_paths` they make the files `agent.sh build-record <ID> scan` marks `security-relevant` in its `mutation-order:` line, the order in which the tests reviewer mutates units (path and glob compared in ASCII lower case, so `LoginController.java` matches `**/*login*.*`). It only orders the review; it adds no gate and no finding. `node ecosystems.mjs check` requires a non-empty list.

`global.test_retry` lists where a project's CI or test-runner configuration retries a test: `file` (a glob), `pattern` (a line pattern, the part of regular expressions that POSIX ERE and JavaScript share) and `what` (the text reported). At handoff IMPLEMENTED one generic scan reports every hit as a note; proofline never retries a test itself. A new CI or runner is one more entry; no shared code names an ecosystem.
