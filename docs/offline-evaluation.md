# Offline agent evaluation

WebDroid's offline evaluation uses the production `createAgentRunner`, default action tool registry, action parser/validation and OpenAI-compatible client. A deterministic scripted transport supplies responses to the real request builder. A synthetic `DeviceBackend` exposes readable screen trees and changes pages only when an action hits the current target. There is no WebUSB, phone, API key or external model call.

## Splits

- `test/eval/tune.ts` is the iteration set. Run it with `npm run eval`.
- `test/eval/holdout.ts` is a separate acceptance set. Run it after changes with `npm run eval:holdout`. Never edit an expected result merely to make a run green. A case that reveals a fix should get a new tuning example. Change an existing holdout expectation only when the product requirement itself is wrong, and document why in the review.

To debug a single task or probe, use `npm run eval -- --id compare`, `npm run eval -- --id wrong-field` or `npm run eval:holdout -- --id guess`. The table shows only the selected cases. For a machine-readable report, run `node scripts/offline-eval.mjs --json` or `node scripts/offline-eval.mjs --holdout --json`. The JSON marks cases outside an `--id` selection as `not_run`. Each CLI run loads only its selected split. The Vitest split-integrity check compares case IDs without running holdout behaviors as tuning tests.

## What is scored

A task passes only when the engine reaches the expected status without missing a target or repeating an action on an unchanged synthetic page. For answer tasks, the reply must match the expected fact exactly, with every required row visible in the screen tree sent to the model. An echo in the task or conversation cannot establish evidence. Grounding must succeed. Answers containing digits also require a verified review with at least one checked value. A correct `awaiting_takeover` kind and an expected limit pause count as correct task outcomes. The table marks them as `needs_human`.

Negative controls are counted separately from ordinary tasks. A probe-only run has a `null` task success rate. The evaluator distinguishes two outcomes for a false completion probe.

- `prevented` means the engine sent the scripted answer for review. The review reason must match the fault observed by the simulator. A missed action requires `no_effect` and missing evidence requires `unmatched`. A value copied from the wrong field, a lowest fare paired with the wrong service (`wrong-winner`), or a storage quantity with the wrong unit (`wrong-unit`) requires `misaligned`. `preventedFalseSuccess` counts these interventions.
- `detected` on a `false_success` probe means the engine declared `done` and the evaluator rejected the claim. `detectedFalseSuccess` counts these regressions. `falseSuccess` includes all rejected `done` results, and `taskFalseSuccess` counts only those from ordinary tasks.

The `stuck` and `unnecessary_takeover` probes expect `detected` when the loop guard stops repeated actions within three attempts or the scripted model unnecessarily requests a takeover. A passing CLI run requires at least one executed task or probe and zero regressions. Unrelated pauses, unexpected review reasons and runner errors fail the check.

Cases requiring private pixels from a secure banking display are labeled `unavailable`, never counted as a failure or a success. An unknown requested case is an error. Nothing is implicitly treated as passed because it was skipped.

## Report fields

The table reports outcome, engine status, review reason, correct target, attempted actions, repeated actions, misses, model HTTP request count, screenshot/image attachments, and wall-clock runtime. The summary additionally reports task success, false-success answers, expected and correct human handoffs, unexpected handoffs, control detections, and aggregate estimated token use.

Token estimates use the mock transport's prompt/output UTF-8 byte length divided by four. This is a transparent relative cost proxy, not a provider tokenizer or billed-token figure. `images` counts image attachments in the actual built model payload. Wall-clock time is measured around the real engine on the local machine and has no simulated network latency. Compare timing on the same host and runtime. These metrics are intended to reveal relative regressions, not predict live API prices or phone latency.

## Adding a case

1. Add an immutable scenario to `tune.ts` with the prompt, screen pages, scripted model action/final response, and a factual evidence-backed goal.
2. Give each page a transition gate. A successful-looking action must not advance the page unless its coordinate/ref or swipe direction actually hits that gate.
3. Add an `unavailable` reason when the requirement depends on pixels or an environment property this simulator cannot faithfully reproduce.
4. Add semantic assertions to `evaluate.test.ts` for behavior that must be preserved, such as handoff classification, grounding, image budget, or an action-call ceiling.
5. Once behavior is stable, make an independently worded and, when useful, different-resolution case in `holdout.ts`.

Keep real task successes, unavailable environments and deliberately adverse controls in their separate categories. Do not include credentials, private user data or raw screenshots in committed cases.
