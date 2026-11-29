---
name: rust
description: Idiomatic Rust, API design, error handling, async/concurrency, Cargo workspaces and lints, Edition 2024, testing, performance, macros, and unsafe/FFI. Use when writing, reviewing, or refactoring .rs files, Cargo.toml, or rust-toolchain.toml, or working with tokio, thiserror, anyhow, serde, or unsafe code.
---

Idiomatic, safe Rust for libraries, binaries, async code, workspaces, and FFI.
Verified against Rust 1.100 (2026-11), edition 2024, thiserror 2.x, anyhow 1.x, tokio 1.x. Repo's toolchain (rust-toolchain.toml, Cargo.toml edition/rust-version) wins.

## Rules

- Never call `.unwrap()` or `.expect()` on fallible paths outside tests or proven invariants; when an invariant holds, `.expect("...")` must state the invariant.
- Libraries expose typed error enums (`thiserror` or hand-written `Error`); applications may use `anyhow`/`eyre` with `.context()`. Preserve error causes (`#[source]`/`#[from]`) and never return `Result<T, String>` or `Result<T, ()>`.
- Borrow before cloning or sharing: restructure borrows or use `mem::take`/`mem::replace` instead of `.clone()` to silence the borrow checker, and avoid premature `Rc<RefCell<T>>`.
- Accept `&str`, `&[T]`, or `impl AsRef<_>` in parameters rather than `&String`, `&Vec<T>`, or `&Box<T>`.
- Prefer lazy iterators (`.iter().map().filter()`) over index loops or throwaway `.collect()` intermediates; avoid `LinkedList`.
- Model domain distinctions and invariants with newtypes, private fields, `#[must_use]`, and `Default` or non-consuming builders; implement `From` (not `Into`) and `Display` (not `ToString`).
- Use concrete types until a second implementation justifies generics or traits; never implement `Deref` to fake inheritance.
- Never block async runtime threads: move blocking I/O or CPU work to `spawn_blocking` or a dedicated thread, drop `std::sync` guards before `.await`, and keep spawned futures `Send + 'static`.
- In `tokio::select!` loops, use only cancellation-safe futures (`recv`/`accept`, not `read_exact`/`write_all`); prefer bounded `mpsc` channels or actor tasks over `Arc<Mutex<T>>` contention.
- Readability (`code-readability`): `let ... else` over nested `match`/`if let` for early exits; bind long iterator chains to named intermediates; shadow with `let` for staged transforms of one value.
- `///` docs add what the signature cannot say: `# Errors`, `# Panics`, invariants, units. Never restate the name ("Returns the X").
- Guard every `unsafe {}` block and `unsafe impl` with a `// SAFETY:` comment above it, and document every `pub unsafe fn` with a `# Safety` section; validate unsafe Rust with `cargo miri test`.
- Replace lossy `as` casts with `TryFrom`/`try_into()`, and replace `transmute` with typed conversions (`from_le_bytes`, `MaybeUninit<T>`, pointer casts).
- Set lint levels (including clippy pedantic/restriction) in `Cargo.toml` `[lints]` or `[workspace.lints]`, never `#![deny(warnings)]` at crate root or levels in `clippy.toml`.
- Keep Cargo features strictly additive, set `resolver = "3"` explicitly in virtual workspaces, and never gate features inside `[target.*.dependencies]`.
- Keep unit tests in-module (`#[cfg(test)] mod tests`), integration tests in `tests/*.rs`, and doctests in `///`; use `proptest`, `insta`, `criterion`, or `divan` only when already present in the repo.
- Default to functions or generics before macros; inspect macro expansion with `cargo expand`.

## References

- `references/idioms-api.md` - read when writing idiomatic Rust, designing public APIs/traits/newtypes/builders, or checking SemVer and Rust API Guidelines.
- `references/errors.md` - read when defining error types, propagating `Result`/`Option`, adding context, or choosing `thiserror` vs `anyhow`/`eyre`.
- `references/async-concurrency.md` - read when writing `async`/`await`, Tokio tasks, locks, channels, actors, `select!`, or graceful shutdown.
- `references/cargo-lints.md` - read when configuring `Cargo.toml`, workspaces, features, profiles, `[lints]`/`clippy.toml`, `cargo-deny`, or Edition 2024 migration.
- `references/testing-perf.md` - read when organizing unit/integration/doc/async/property/snapshot tests, fakes, benchmarks, or profiling and optimizing hot paths.
- `references/unsafe-ffi-macros.md` - read when writing `unsafe`, raw pointers, `MaybeUninit`, FFI/`extern`, Miri checks, `macro_rules!`, or proc macros.
