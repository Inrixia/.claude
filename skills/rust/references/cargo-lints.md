# Cargo, Workspaces, Lints, and Edition 2024

## Workspace and Features

```toml
# Root Cargo.toml (virtual manifest)
[workspace]
members  = ["core", "cli"]
resolver = "3"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }

[workspace.lints.rust]
unsafe_code = "forbid"

[workspace.lints.clippy]
all      = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }
```

- Set `resolver = "3"` explicitly in virtual workspaces (it is not inferred without `[package]`; Edition 2024 implies v3 on package crates).
- Centralize shared deps in `[workspace.dependencies]` and opt in via `dep.workspace = true`.
- Keep Cargo features strictly additive: feature unification builds each crate once with the union of all enabled features, so subtractive features (`no_std`, `disable_foo`) break unrelated consumers. Gate with positive `#[cfg(feature = "std")]`.
- Use `default-features = false`, `optional = true`, `dep:pkg`, and weak `pkg?/feat` so enabling one feature does not pull unrelated optional crates.
- `[target.'cfg(unix)'.dependencies]` cannot inspect `feature`, `test`, or `debug_assertions`; use `[features]` instead.
- `build.rs` must emit `cargo::rerun-if-changed=...` (double colon since 1.77), otherwise Cargo reruns it on any package file change.
- `[profile.*]`, `[patch]`, and `[replace]` are ignored outside the workspace root manifest.

## Lints, Clippy, and `cargo-deny`

- Never put `#![deny(warnings)]` at crate root (new compiler warnings break builds); enforce `-D warnings` in CI `RUSTFLAGS` or curate `[lints]` / `[workspace.lints]` in `Cargo.toml` (`[lints] workspace = true` in members).
- Set group lints with `priority = -1` so specific overrides win; tune pedantic noise (e.g., `module_name_repetitions = "allow"`) in `[lints.clippy]`.
- `clippy.toml` configures thresholds (`msrv`, `too-many-arguments-threshold`, `disallowed-names`), never lint levels.
- `cargo deny check` (`deny.toml`) enforces `[advisories]` (RUSTSEC), `[licenses]` SPDX allowlists, `[bans]` (`multiple-versions`, `wildcards`), and `[sources]` (`unknown-registry = "deny"`, `unknown-git = "deny"`).

| Profile key | `dev` default | `release` default | Notes |
|-------------|---------------|-------------------|-------|
| `opt-level` | `0` | `3` | `"s"` / `"z"` for size |
| `debug` | `true` | `false` | `"line-tables-only"` for release profiling |
| `lto` | `false` | `false` | `"thin"` / `"fat"` in release |
| `codegen-units` | `256` | `16` | `1` maximizes release inlining |
| `panic` | `"unwind"` | `"unwind"` | package overrides cannot set `panic`/`lto` |

## Edition 2024 Changes and Migration

| Change | Action / Impact |
|--------|-----------------|
| RPIT lifetime capture | `-> impl Trait` captures all in-scope lifetimes; narrow with `+ use<...>` (`impl_trait_overcaptures`) |
| `unsafe extern` & unsafe attrs | `extern` blocks require `unsafe extern`; write `#[unsafe(no_mangle)]` / `export_name` / `link_section` |
| Newly `unsafe` std fns | `env::set_var`, `env::remove_var`, `CommandExt::before_exec` require `unsafe {}` (audit concurrency) |
| `unsafe_op_in_unsafe_fn` | Warns inside `unsafe fn` without inner `unsafe {}` blocks |
| `static_mut_refs` denied | Creating `&` / `&mut` to `static mut` is denied; use atomics, `OnceLock`, or `&raw` |
| Temporary scopes | `if let` drops scrutinee temps before `else`; tail-expr temps drop at block end before locals |
| Never-type fallback | Unconstrained `!` falls back to `!` instead of `()`; annotate types where `?` inference breaks |
| Macro `$x:expr` & `gen` | `$x:expr` matches `const {}` and `_` (`expr_2021` keeps old behavior); `gen` is reserved (`r#gen`) |
| `Box<[T]>::into_iter`, `let` chains, prelude | `Box<[T]>` iterates by value; `Future`/`IntoFuture` in prelude; `if let A = x && let B = y` allowed |

Migration order: `cargo update` -> `cargo fix --edition` -> set `edition = "2024"` -> audit inserted `unsafe {}` and manual lints (`static mut`, tail drops, `!` fallback) -> `cargo test` -> `cargo fmt` (uses `style_edition = "2024"`, commit separately).
