# Rust Error Handling

## Layer Rule

| Layer | Representation | Notes |
|-------|----------------|-------|
| Library / public API | `thiserror` enum or hand-written `Error` enum | `thiserror` stays private to implementation; swapping to manual impls is non-breaking |
| Application / CLI / service | `anyhow::Result<T>` (or `eyre`) + `?` + `.context()` | type-erased, prints source chain (`{:#}` / `{:?}`) |
| Strict `no_std` / zero-dep | hand-written enum + `impl core::error::Error + Display + From` | `core::error::Error` stable since Rust 1.81; `thiserror 2.x` supports `no_std` with `default-features = false` |

- Never expose `anyhow::Error` in a library's public signature: callers lose typed matching and couple to your dependency.
- Never return stringly-typed or unit errors (`Result<T, String>`, `Result<T, ()>`); clippy warns on `result_unit_err`.

## `unwrap()` and `expect()` Discipline

- Never call `.unwrap()` or `.expect()` on fallible paths in library or production code; propagate with `?`.
- Reserve `.expect("...")` for tests, examples, and proven invariants where failure is a bug; the message must state the invariant ("should ... because ..."):

```rust
let port: u16 = raw_port
    .parse()
    .expect("DEFAULT_PORT constant should be a valid u16");
```

- Return `Result` for recoverable failures (bad input, missing files, network errors); enforce valid domain states at construction with validated newtypes.

## Propagation and Context

| Need | Pattern |
|------|---------|
| Propagate `Result`/`Option` | `?` |
| Auto-convert across boundaries | `#[from]` (implies `#[source]`) or `impl From<E>` |
| `Option` -> `Result` | `.ok_or_else(\|\| MyError::Missing)` |
| `Result` -> `Option` | `.ok()` |
| Add context in app layer | `.with_context(\|\| format!("loading {}", path.display()))` |
| Add context in typed error | struct variant field + `#[source]` + `.map_err(...)` |
| Fallible `main` | `fn main() -> anyhow::Result<()>` |

## Typed Library Error Pattern

```rust
use std::path::PathBuf;

#[derive(thiserror::Error, Debug)]
pub enum ConfigError {
    #[error("config not found at `{path}`")]
    Missing { path: PathBuf },
    #[error("failed to read `{path}`")]
    Read {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error(transparent)]
    Parse(#[from] toml::de::Error),
}
```

- Never swallow the underlying error in `.map_err(|_| Generic)`; keep it via `#[source]` or `#[from]`.
- Never include the source error both in `#[error("...: {source}")]` and via `#[source]`: `Display` becomes redundant when callers print the chain. Keep `Display` short or use `#[error(transparent)]`.
