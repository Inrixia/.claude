# Rust Idioms and Public API Design

## Ownership, Borrowing, and Iterators

- Restructure borrows, split fields, or use `std::mem::take`/`std::mem::replace` instead of `.clone()` to satisfy the borrow checker (`redundant_clone`, `unnecessary_to_owned`).
- Avoid premature `Rc<RefCell<T>>`: prefer plain ownership, arena + indices for graphs, and `Weak` to break cycles; never hold a `RefCell` borrow across `.await`.
- Prefer lazy iterators (`.iter().map().filter()`, `filter_map`) over `0..v.len()` index loops (`needless_range_loop`) and throwaway `.collect()` calls (`needless_collect`).
- Use `let ... else` to keep the happy path unindented, `matches!(x, P)` / `.is_some()` / `.is_ok()` over single-arm checks, `.cloned()` over `.map(|x| x.clone())`, and bare tail expressions without `return`.
- Accept `&str`, `&[T]`, `impl AsRef<_>`, or `impl IntoIterator` in parameters instead of `&String`, `&Vec<T>`, or `&Box<T>` (`ptr_arg`, `borrowed_box`). Take `R: Read` / `W: Write` by value.

```rust
let Some(cfg) = load_config() else {
    return Err(Error::MissingConfig);
};
```

## Naming and Conversions (C-*)

- `UpperCamelCase` types/traits (`Uuid`, not `UUID`), `snake_case` functions/variables, `SCREAMING_SNAKE_CASE` constants (`C-CASE`).
- Conversion prefixes by cost (`C-CONV`): `as_` (free borrow), `to_` (costly copy/alloc), `into_` (consumes `self`).
- Drop `get_` prefix on getters (`C-GETTER`); name iterators `iter`, `iter_mut`, `into_iter` with matching `Iter`/`IntoIter` types (`C-ITER`).
- Implement `From`/`TryFrom`/`AsRef` rather than `Into`/`TryInto` (`C-CONV-TRAITS`), and `fmt::Display` rather than `ToString`.

## Dispatch and Trait Design

| Form | Dispatch | Use when |
|------|----------|----------|
| `<T: Trait>` | static, monomorphized | hot paths; caller may need turbofish |
| `impl Trait` (arg) | static, anonymous generic | no turbofish needed (swapping to `<T>` is breaking) |
| `dyn Trait` | dynamic vtable | heterogeneous collections (`Vec<Box<dyn Trait>>`), code size |

- `fn f() -> impl Trait` returns one hidden concrete type; use `Box<dyn Trait>` to return different types per branch.
- Prefer concrete types until a second implementation exists; avoid reflexive generics/traits (`type_complexity`).
- Seal traits when downstream crates must not implement them so adding methods stays non-breaking (`C-SEALED`):

```rust
pub trait Codec: private::Sealed {
    fn encode(&self) -> Vec<u8>;
}
mod private {
    pub trait Sealed {}
    impl Sealed for u64 {}
}
```

## Types, Builders, and Encapsulation

- Derive or implement common traits eagerly (`Debug, Clone, Eq, PartialEq, Ord, PartialOrd, Hash, Default`) since downstream crates cannot add them (`C-COMMON-TRAITS`, `C-DEBUG`).
- Use newtypes for domain distinctions (`Meters(f64)` vs `Seconds(f64)`) and to hide private representations (`C-NEWTYPE`, `C-NEWTYPE-HIDE`).
- Keep struct fields private with accessors except plain data records (`C-STRUCT-PRIVATE`); put trait bounds on `impl` blocks rather than struct/enum definitions (`C-STRUCT-BOUNDS`).
- Mark pure or value-returning constructors/methods `#[must_use]` where ignoring the return value is a bug.
- Use named enums/newtypes instead of `bool`/`Option` flags (`C-CUSTOM-TYPE`), `bitflags` for flag sets (`C-BITFLAG`), and non-consuming builders (`new()`, `&mut self -> &mut Self` setters, `&self` build) for complex construction (`C-BUILDER`).
- Never implement `Deref`/`DerefMut` to fake inheritance (`C-DEREF`); use composition and explicit methods. Never use `&mut` out-parameters (`C-NO-OUT`); return a struct or tuple.

## SemVer and Public API Checklist

- Mark growable enums and structs `#[non_exhaustive]` before publishing (`cargo semver-checks` in CI catches breaks).
- **Breaking**: adding a variant to a non-`#[non_exhaustive]` enum; adding a private field when all were public; adding a non-defaulted trait item; changing trait object safety; removing/renaming a public item or feature; leaking private types in public signatures.
- **Non-breaking**: adding new public items, defaulted trait methods, `#[must_use]`, loosening generic bounds, making an `unsafe fn` safe, adding Cargo features.
- Additional C-* rules: `C-COLLECT` (`FromIterator` + `Extend`), `C-SEND-SYNC`, `C-VALIDATE` (validate inputs), `C-DTOR-FAIL`/`C-DTOR-BLOCK` (destructors never fail and offer non-blocking close), `C-OBJECT` (keep traits dyn-compatible when useful), `C-FAILURE` (document errors, panics, safety).
