# Rust Unsafe, FFI, and Macros

## `unsafe` Discipline and Invariants

- Keep `unsafe` blocks as small as possible and isolate them behind a safe public abstraction.
- Place a `// SAFETY: ...` comment directly above every `unsafe {}` block and `unsafe impl` stating why all preconditions hold (`clippy::undocumented_unsafe_blocks`).
- Document every `pub unsafe fn` with a `# Safety` section listing caller preconditions (`clippy::missing_safety_doc`).

```rust
// SAFETY: `ptr` came from `Box::into_raw`, is aligned, non-null, initialized,
// and exclusively owned here.
let val: &mut T = unsafe { &mut *ptr };
```

- Pointer dereference (`&*ptr`, `&mut *ptr`) requires alignment, non-null, full `size_of::<T>()` dereferenceability within one live allocation, valid bit-pattern for `T`, and valid provenance (never fabricate access provenance via `usize -> *const T` round-trips).
- Aliasing: never create overlapping `&mut` references or mutate behind `&` without `UnsafeCell`. Never construct invalid primitive values (non-0/1 `bool`, null ref, uninit integer), even if unused.

## Safe Alternatives to `as` and `transmute`

| Need | Prefer | Avoid |
|------|--------|-------|
| Narrowing / signed int cast | `TryFrom` / `try_into()` | `x as u32` (`cast_possible_truncation`, `cast_sign_loss`) |
| Lossless widening | `From` / `into()` | `x as u64` (`cast_lossless`) |
| Bytes <-> integer | `u32::from_le_bytes` / `to_le_bytes` | `transmute` |
| Deferred / partial init | `MaybeUninit<T>` + `.write()` + `assume_init()` | `mem::uninitialized` / `mem::zeroed` |
| `&T` -> `&mut T` | `UnsafeCell` / `Cell` / `RefCell` | `transmute` (always UB) |

## FFI and Miri

- Annotate every struct/enum crossing FFI with `#[repr(C)]` (or `#[repr(transparent)]` for single-field wrappers); never rely on `repr(Rust)` layout.
- Edition 2024 requires `unsafe extern "C" { ... }` blocks; mark individual items `safe` only after verifying their FFI invariants.
- Model nullable C function pointers as `Option<extern "C" fn(...)>`.
- Unwinding across `extern "C"` aborts the process (defined since Rust 1.81); catch panics with `std::panic::catch_unwind` at the boundary or use `"C-unwind"` intentionally.
- Generate bindings with `bindgen` / `cbindgen` rather than hand-translating C headers.
- Run `cargo miri test` to detect UB (out-of-bounds, use-after-free, uninit reads, Stacked/Tree Borrows aliasing); Miri cannot execute foreign C calls, so pair it with integration tests and sanitizers for FFI code.

## Declarative and Procedural Macros

- Reach for functions or generics first; use macros only for variadic arity, item/trait boilerplate generation, or custom DSL syntax.
- `macro_rules!`:
  - `tt` forwards arbitrary tokens; `expr` (Edition 2024 includes `const {}` and `_`; use `expr_2021` for old matching) and `stmt` only allow `=>`, `,`, `;` in their follow-set.
  - Hygiene is mixed-site: pass caller-visible identifiers in via `$x:ident`.
  - Prefix crate-internal items with `$crate::` and std items with `::core::` / `::std::` in `#[macro_export]` macros.
- Procedural macros (`proc_macro`, `proc_macro_derive`, `proc_macro_attribute`):
  - Must live in a dedicated crate with `[lib] proc-macro = true`.
  - Output is unhygienic: emit absolute paths (`::core::option::Option`) and prefixed helper names (`__mycrate_...`).
  - Use `syn`, `quote`, and `proc-macro2` (testable outside compiler); debug expansion with `cargo expand path::to::item`.
