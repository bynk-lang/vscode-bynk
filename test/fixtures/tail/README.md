# `bynk tail --format json` fixtures

`bynk-tail-events.jsonl` is what `bynk tail --format json` writes to stdout (one event per
line), for bynk v0.909.1 (`bynk-lang/bynk` tag `v0.909.1`).

**Verbatim** from the compiler's own test `recorded_wrangler_json_becomes_log_and_exception_events`
(`bynk/src/tail.rs`), which parses the recorded Wrangler fixture `bynk/src/fixtures/wrangler_tail.jsonl`:
lines 2, 3, 4 (the `log` and `exception` events of a thrown handler, with their `at`), 5 (the
`exceededCpu` log) and 6 (the sampled `request`, with `worker`, `member_context` and `at`).

**Derived, not recorded**: line 1 (`tail_started`, written from the `TailEvent` serialisation:
`environment`, `script`, `mapping` and `trace_sample` are the v0.908.13 to v0.908.22 fields) and line 7
(the joined callee's `request`, built from the compiler's assertions in
`a_joined_callees_request_names_its_parent_and_the_service` and
`a_request_names_its_worker_and_the_member_that_served_it`). The overload events the stand-in writes in
its `overload` mode are built from the compiler's `a_tail_info_type_is_passed_through_as_given`.

There is no live capture of `bynk tail` against Cloudflare: the compiler's own fixture says so. No test in
this repository contacts Cloudflare; these files and fakes stand in.
