# Rust Testing and Performance

## Test Organization and Style

| Kind | Location | Rules |
|------|----------|-------|
| Unit | `#[cfg(test)] mod tests` in source file | `use super::*;`; tests private internals without widening `pub` |
| Integration | `tests/*.rs` | each file is a separate crate testing public API only |
| Shared test helpers | `tests/common/mod.rs` | `mod.rs` avoids Cargo treating `common.rs` as a test binary |
| Doctest | fenced code in `///` | compiled and run by `cargo test`; use `no_run` or `# ` hidden setup |
| Async | `#[tokio::test]` | requires `macros` + `rt`; use `start_paused = true` (`test-util`) for virtual time |

- Use `assert_eq!` / `assert_ne!` with context messages rather than `assert!(a == b)`.
- Use `#[should_panic(expected = "substring")]` (never bare `#[should_panic]`, never combined with `-> Result<...>`).
- Test observable behavior across narrow trait seams with fakes for external boundaries (clock, fs, network); avoid mocking internals or asserting call counts.
- Run control: `cargo test --test NAME`, `cargo test --doc`, `cargo test -- --nocapture`, `cargo test -- --test-threads=1`.

## Property, Snapshot, and Benchmark Tools (Only If Present in Repo)

- **proptest / quickcheck**: use `proptest! { #[test] fn prop(x in ...) { prop_assert!(...); } }` for invariants across generated inputs; shrink and keep regression files.
- **insta**: `assert_snapshot!` / `assert_debug_snapshot!` / `assert_yaml_snapshot!`; review diffs with `cargo insta review` (CI runs with `INSTA_UPDATE=no`).
- **criterion / divan**: configure `[[bench]]` with `harness = false`, wrap inputs/outputs in `std::hint::black_box` to prevent dead-code elimination, and rely on Criterion's `change:` verdict (confidence interval, p=0.05) rather than single noisy runs.

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn expires_after_deadline() {
        tokio::time::advance(std::time::Duration::from_secs(5)).await;
    }
}
```

## Performance Rules

- Always benchmark and profile `--release` builds before optimizing; dev builds are 10-100x slower.
- Profilers by question: `perf` / `samply` / `cargo flamegraph` (CPU hotspots, enable `[profile.release] debug = "line-tables-only"`), Cachegrind (cache/instructions), DHAT (allocations and peak heap).
- Prefer `Vec` or `VecDeque` over `LinkedList` (`clippy::linkedlist`); pre-allocate with `Vec::with_capacity` / `reserve` and reuse buffers via `.clear()`.
- Return `Cow<'a, str>` when output is usually borrowed and only occasionally owned.
- Box rare large enum variants (> ~128 bytes) so the enum size stays small on moves.
- Clone `Rc`/`Arc` freely (refcount bump), avoid cloning heap buffers (`String`/`Vec`).
- Keep lock critical sections minimal: compute outside the lock, use `RwLock` for read-heavy shared state, or shard hot locks.
- Add `#[inline]` mainly on small hot cross-crate or generic functions and verify with benchmarks; avoid blanket `#[inline(always)]`.
