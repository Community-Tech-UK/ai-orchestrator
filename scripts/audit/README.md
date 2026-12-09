# Read-only research measurements

These commands read an explicit normalized JSONL export, never a live database.
They write only JSONL to stdout. No dependencies or copied checkout are needed.

```sh
node scripts/audit/context-ceiling-replay.mjs export.jsonl --ceiling 272000
node scripts/audit/composition-scan.mjs export.jsonl
node scripts/audit/polling-scan.mjs export.jsonl --repeats 3
node --test scripts/audit/measurement-kit.test.mjs
```

Each line needs `messageId` (globally unique), `sessionId`, `sessionKind`
(`human`, `queue`, `loop`, `scheduled`, `research-sweep`), `timestamp` (epoch ms),
`readTokens` (cached input), `writeTokens` (all other input, including cache writes),
and `outputTokens`. Counts are nonnegative finite numbers. Optional `contextTokens`
is the measured request context; `component` labels a measured composition category;
`toolName` enables polling classification. Export one usage event per message; do not
mix cumulative session totals with per-message totals. Classify research sessions
before exporting. Unknown session kinds or missing IDs are rejected, not guessed.

Coverage is printed before each result, including rejected rows, duplicates,
excluded research and the rows carrying context/tool measurements. Message IDs
are deduplicated globally. Every ratio includes the read/write/output mix. At least
three source scans must agree; changed input fails the run. Timing repeats are
stability checks, not three independent samples. ±3% is noise.

The ceiling replay is a **modelled per-request bound**, scaling processed input by
`min(1, ceiling/contextTokens)` on measured requests. It excludes compaction calls,
retries and quality effects; it cannot establish actual savings. Missing context
requests are excluded from the model and counted in coverage. Composition and
tool-name polling counts are observed. A frequent poll is not proof of waste.

Keep raw exports private and outside tracked files. Reports contain counts and
component labels, never message bodies. The scripts do not gather or upload data.

## Transcript and cost-row counts

`npm run audit:token-leaks -- <mode> --since YYYY-MM-DD [--until YYYY-MM-DD] [--json]`
(`scripts/token-leak-count.mjs`) is separate from the export scripts above: it reads
Claude transcripts and Harness's cost-attribution rows directly, not an export. It is
read-only, `--since` is required, and it prints coverage, labelled counts ("observed"
or "modelled") and one `Verdict:` line, never message text, file paths or ids.
Folders: `--userdata`, `--projects` (replaces transcript discovery) and `--cost-dir`
(else `AIO_COST_ATTRIBUTION_DIR`, else `<userdata>/cost-attribution`).

- `repeat-reads`: Read calls that repeat an earlier read of the same lines with no
  edit or shortening between (Claude 2.1.317 and later only). Fewer than 200 Read
  calls is `not-enough-data`; 3% of input tokens or more is `follow-up-plan`.
- `skill-list`: attachments sent again right after a shortening. Always `build-nothing`.
- `first-request`: first turns of a session, with a warm peer in the 5 minutes before,
  that missed the cache. A cost row is a whole turn, so Claude's first request is read
  from its transcript; elsewhere the share is only bounded. 25% or more of 30 or more
  turns is `follow-up-plan`; `build-nothing` only when every counted group is proved
  under 25%, otherwise `cannot-tell`.
- `tool-output`: command and file output as a share of input tokens, main and helper
  transcripts apart. Always `build-nothing`; the numbers are the answer.

Text is modelled as 4 characters per token, and a tool result is re-read by every
later request up to the next shortening. File changes made through Bash are not seen.

## Plan reads in step jobs

`npm run audit:plan-reads -- --since YYYY-MM-DD [--userdata <dir>] [--projects <dir>]`
(`scripts/plan-read-count.mjs`) reads Claude's session records only, read-only, and counts how
much of a `_plan.md` file Plan Queue step jobs read: whole reads, reads by line range, refused
reads, characters of plan text returned per step job, and how many whole readers also edited a
plan. It prints counts and one `Verdict:` line (`not-enough-data` under 10 step jobs,
`reads-whole-plan` at 25% or more, otherwise `reads-by-range`), never a path, id or message text.
Other providers are not counted.
