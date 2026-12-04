# `bynk tail --format json` fixtures

`bynk-tail-events.jsonl` is what `bynk tail --format json` writes to stdout (one event per
line), for bynk v0.902.18 (`bynk-lang/bynk` tag `v0.902.18`, commit `0b6d78c`).

**Verbatim** from the compiler's own test `recorded_wrangler_json_becomes_log_and_exception_events`
(`bynk/src/tail.rs:912-946`), which parses the recorded Wrangler fixture
`bynk/src/fixtures/wrangler_tail.jsonl`: lines 2, 3, 4 (the `log` and `exception` events of a
thrown handler), 5 (the `exceededCpu` log) and 6 (the sampled `request`).

**Derived, not recorded**: line 1 (`tail_started`, written from the `TailEvent` serialisation,
`tail.rs:50-59`) and line 7 (the joined callee's `request`, built from the compiler's assertions in
`a_joined_callees_request_names_its_parent_and_the_service`, `tail.rs:951-960`).

There is no live capture of `bynk tail` against Cloudflare: the compiler's own fixture says so
(`tail.rs:773-784`). No test in this repository contacts Cloudflare; these files and fakes stand in.
