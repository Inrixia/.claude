# Rust Async and Concurrency

## Choosing Sync Primitives

| Situation | Use |
|-----------|-----|
| Single counter or flag (no compound invariant) | `AtomicUsize` / `AtomicBool` (`Ordering::Relaxed` for plain counters) |
| Short critical section, no `.await` while locked | `std::sync::Mutex` (cheaper; preferred) |
| Must hold lock across `.await` | `tokio::sync::Mutex` (guard is `Send`, higher cost) |
| Shared resource with many callers | actor task owning state + `mpsc` commands + `oneshot` replies |
| Many -> one, stream of messages | bounded `tokio::sync::mpsc::channel(n)` (avoid `unbounded_channel`) |
| One -> one, single reply | `tokio::sync::oneshot` |
| Many -> many, every message seen | `tokio::sync::broadcast` |
| Many -> many, latest value only | `tokio::sync::watch` |

- Avoid `Arc<Mutex<T>>` cloned across tasks when a single owner actor task + `mpsc` eliminates lock contention and deadlocks (`if_let_mutex`).

## Executor, Blocking, and `Send` Rules

- Never block runtime worker threads with `std::thread::sleep`, synchronous I/O, or heavy CPU loops; keep work between `.await` points brief (under ~10-100us). Use `tokio::task::spawn_blocking` for short blocking ops or a dedicated OS thread for long-lived blocking work.
- `JoinHandle::abort()` does not interrupt an already-started `spawn_blocking` closure; signal cancellation cooperatively (e.g., `AtomicBool` or `CancellationToken`).
- Drop `std::sync::MutexGuard` and `RefCell` borrows in an inner block before `.await`: holding `!Send` guards across `.await` makes the future `!Send` or deadlocks (`await_holding_lock`, `await_holding_refcell_ref`).
- `tokio::spawn` requires `Send + 'static` futures; never hold `Rc` or non-`Send` state across `.await` in spawned tasks, and never wrap `!Send`/`!Sync` payloads in `Arc` (`arc_with_non_send_sync`).
- Prefer `async fn` directly over manual `fn f() -> impl Future { async { ... } }` or `async { fut.await }` (`manual_async_fn`, `redundant_async_block`).

## Cancellation Safety and `tokio::select!`

- `tokio::select!` races branches and drops losing futures at their current `.await` point.
- In a `select!` loop, every restarted branch must be cancellation-safe:
  - Safe: `mpsc::Receiver::recv`, `TcpListener::accept`, `AsyncReadExt::read`, `CancellationToken::cancelled`.
  - Unsafe (lose partial progress/bytes when dropped): `read_exact`, `read_to_end`, `write_all`. Move unsafe operations outside the loop, buffer state manually, or hold the future across loop iterations (`tokio::pin!`).
- `tokio::time::timeout(d, fut)` drops `fut` on expiry; `fut` must yield at `.await` points to be timed out.

## Actor and Graceful Shutdown Pattern

```rust
enum Command {
    Get { key: String, reply: oneshot::Sender<Option<Vec<u8>>> },
}

async fn store_actor(mut rx: mpsc::Receiver<Command>) {
    let mut store = std::collections::HashMap::new();
    while let Some(Command::Get { key, reply }) = rx.recv().await {
        let _ = reply.send(store.get(&key).cloned());
    }
}
```

- For shutdown, pass a cloned `tokio_util::sync::CancellationToken`, `select!` on `token.cancelled()`, call `token.cancel()` once, and await task `JoinHandle`s.
- Use native `async fn` in traits (stable since Rust 1.75) for static dispatch; use `#[async_trait]` only when `dyn Trait` object safety or explicit `+ Send` bounds on trait futures are needed.
