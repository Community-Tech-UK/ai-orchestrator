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

## Spare weekly usage: which weeks can settle live check 9

`npm run audit:spare-week -- [--provider claude] [--account <name>] [--enabled-from <ISO time>] [--history <file>] [--json]`
(`scripts/spare-week-report.mjs`) reads the usage monitor's log (`~/.usage/history.jsonl`) and nothing else: no network,
no writes, no provider call. Per account it lists each weekly reset as an account-week with its unused share, whether paid
credits moved between readings within 6 hours either side of the reset (strictly before and after it: a reading stamped
at a reset time (from the earliest to the latest one the week names) is on neither side, but if the readings either side agree and it says something different, the credits
are `credit-readings-conflict`, because the amount changed on one side of the reset or the other; only when both carry a paid amount in the same
currency, written as a currency sign (not the generic `¤`, which names no currency) or a three-letter currency code the runtime knows, such as `£1.00/£58.00` or `USD 1.00/USD 58.00`; `credit-currency-changed` when the two sides differ), and a status. `--enabled-from` is when one account's spare-time switch went on, so it is refused without `--account`: run
without either first to list the sign-ins (the unlabelled one is `'(original sign-in)'`). Weeks that ended at or before
that time are the baseline (at least 2 with a known end; a week ends at the latest reset time its readings name, so one
whose reset times straddle the switch moment is `partial-week`, on neither side), and only a week that began at or after
it can be `qualifies`.
A week began 7 days before its reset, or at the account's previous recorded reset if that is earlier and less than two
weeks before. Any change in the paid amount counts as moved, to the last digit shown (`KWD 10.000` to `KWD 10.004`
moved), compared as exact decimal text however long the amount. A reading whose time is not a real number is skipped,
as is a line whose `account` is not a name (a number, null, empty) or is literally `'(original sign-in)'`, so
another account's readings never count as the unlabelled sign-in's, and a reading stamped after the moment the report
runs (it has not happened yet, so it is never the end of a week or a credits reading either side). A line whose
all-models reset is not a real number names no week, and its credits reading has no amount; a credits reading whose percentage is not a number from 0 to 100 has no paid amount, but it is still the nearest reading on its side, so a further reading never stands in for it (`no-credit-amounts`).
A line stamped at or after the weekly reset it names is the monitor repeating an old reading, so its weekly figures and
reset time count for nothing, and when every all-models weekly reset it names has passed (readable percentage or not),
nor do its credits (a credits amount is taken only from a line with a readable all-models weekly window whose reset is still ahead; on any other line that is not such a repeat, the credits reading has no amount).
A line whose fullest weekly window is not known (a weekly percentage outside 0 to 100, or a model's weekly window such as
`weekly Fable` whose own reset has passed or is not given, so its figure may be from before that reset, or is more than 15
minutes before the all-models reset the same line names, so that window starts again before the week ends) never ends a week.
Any weekly reading stamped after a week's last reading and before the latest reset time the week names (a line with no
readable all-models window, or one of the same week stamped between its reset times, included) makes the end
`end-unknown`: until then the account may not have reset, and the earlier reading may show the week emptier than it was. Readings
stamped at the same moment that disagree leave that moment unknown: the end of the week (`end-unknown`), or the credits on
one side (`credit-readings-conflict`); two credits windows on one line are two such readings. A week's end is also unknown
when a reading that names another week is stamped at the same moment as its last reading or after it, and is stamped
before the latest reset time the week names (until then it may not have reset) or names a reset more than 15 minutes short
of a week after that time (a weekly window lasts a week, so the reset was moved, not reached). One moment never counts as the end of two
weeks, and a moved reset counts as one week.
`--enabled-from` must be a date and time that exists, with its zone (`2026-12-20T09:00:00Z` or `+01:00`); `2026-02-30`
or a time without a zone is refused, and so is a fraction of a second finer than the log's times can hold
(`2026-12-13T00:00:00.000000001Z`; to the microsecond is fine). A week's unused share is compared with the baseline
mean exactly, as the decimals the log shows, so a week leaving exactly the baseline's share is not lower. An unknown option, an option given twice (`--json` included) or one without a value
is refused rather than falling back to the default log. Without `--enabled-from` no week qualifies. It never says the check passed: that the switch stayed on all week
with ready tickets is not in the log.
