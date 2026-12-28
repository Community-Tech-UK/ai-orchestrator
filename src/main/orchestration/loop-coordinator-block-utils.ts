import { execFile } from 'node:child_process';
import * as path from 'path';
import { promisify } from 'node:util';
import {
  coercePendingInput,
  createLoopPendingInput,
  type LoopPendingInput,
  type LoopState,
} from '../../shared/types/loop.types';
import type { DegradedReason } from '../cli/adapters/degraded-output-classifier';
import { evaluatePostCompactionCanary } from './loop-context-survival';
import { isTransportFailureOnlyOutput } from './loop-transport-failure-output';

const execFileAsync = promisify(execFile);

/**
 * Pi Task 18: when the loop would complete, convert queued `follow-up` messages
 * into next-iteration hints so they run "before you finish."
 *
 * Drain policy (per-message `drainMode`, FIFO): messages drain from the front
 * until — and including — the first `one-at-a-time` message, at which point the
 * remaining follow-ups stay deferred for the NEXT completion seam. With the
 * default `all` mode (no one-at-a-time), the whole batch drains at once.
 *
 * Returns the re-queued list (drained→`queue`, remaining kept as `follow-up`),
 * how many drained, and how many remain; or null when there are no follow-ups.
 */
export function drainFollowUpsForCompletion(
  pending: readonly (string | LoopPendingInput)[],
): { requeued: LoopPendingInput[]; followUpCount: number; remainingFollowUps: number } | null {
  const coerced = pending.map(coercePendingInput);
  const nonFollowUps = coerced.filter((i) => i.kind !== 'follow-up');
  const followUps = coerced.filter((i) => i.kind === 'follow-up');
  if (followUps.length === 0) return null;

  let cut = followUps.length;
  for (let i = 0; i < followUps.length; i++) {
    if (followUps[i].drainMode === 'one-at-a-time') {
      cut = i + 1; // drain this one, defer the rest
      break;
    }
  }
  const toDrain = followUps.slice(0, cut);
  const remaining = followUps.slice(cut);
  const requeued = nonFollowUps
    .concat(toDrain.map((f) => createLoopPendingInput(f.message, { kind: 'queue', source: f.source })))
    .concat(remaining);
  return { requeued, followUpCount: toDrain.length, remainingFollowUps: remaining.length };
}

/**
 * B5: run the post-compaction health canary. If the prior iteration reset the
 * context and this turn came back void, probe the workspace; return pause details
 * when the executor/workspace is genuinely unresponsive, else null (defer to
 * normal no-progress handling). See `evaluatePostCompactionCanary`.
 */
export async function evaluatePostCompactionCanaryPause(params: {
  postCompaction: { seq: number; reason: string } | undefined;
  childResultVoid: boolean;
  workspaceCwd: string;
  probeTimeoutMs: number;
}): Promise<{ reason: string; probeDetail: string; compactedAtSeq: number } | null> {
  if (!params.postCompaction || !params.childResultVoid) return null;
  const probe = await runWorkspaceLivenessProbe(params.workspaceCwd, params.probeTimeoutMs)
    .catch((err) => ({ alive: false, detail: `liveness probe threw: ${err instanceof Error ? err.message : String(err)}` }));
  const canary = evaluatePostCompactionCanary({ iterationVoid: true, workspaceAlive: probe.alive });
  if (!canary.failed) return null;
  return {
    reason: `post-compaction canary failed (compacted at seq ${params.postCompaction.seq}: ${params.postCompaction.reason}): ${canary.reason}`,
    probeDetail: probe.detail,
    compactedAtSeq: params.postCompaction.seq,
  };
}

/** Why an attempt counts as degraded — drives the bounded retry at the coordinator seam. */
export type DegradedIterationKind =
  | 'invocation-error'
  | 'void-iteration'
  | 'transport-failure'
  | 'adapter-degraded';

export interface DegradedIterationChildResult {
  output: string;
  filesChanged: unknown[];
  toolCalls: unknown[];
  /** A3: adapter-layer degraded classification, when the feature flag was on. */
  degradedReason?: DegradedReason;
  /** Structured plan-limit rejection; never a degraded turn. */
  providerQuotaExhausted?: boolean;
}

export function getBlockOverrideInterventionText(): string {
  // Follow-up (out of scope here): adapter-layer empty/batched tool-output
  // detection + retry belongs in the CLI adapter path, not coordinator logic.
  // Tracked: docs/plans/2026-05-30-loop-adapter-degraded-output-detection.md
  return (
    'Your block intent was NOT honored. A workspace liveness probe just confirmed the ' +
    'toolchain is responsive (shell + file reads work). Your earlier "tooling is dead / ' +
    'empty output" reading was almost certainly delayed/batched tool output or a stale/synthetic ' +
    'read — NOT a real outage. Re-establish ground truth with SINGLE, exit-0 commands (no chained ' +
    'commands, no parallel batches — one failed command can cancel a whole batch). Do not trust any ' +
    'earlier file read; re-read fresh before concluding anything is missing or broken. Then continue the task. ' +
    'If you need something from a person (a decision, a file, access), block again and name it; the loop will pause.'
  );
}

const NEEDS_A_PERSON =
  /\?(?=[\s"'’”*_)`]|$)|\b(?:missing|permission|denied|rejected|approv\w*|allow|password|credentials?|token|key|expired|administrator|sudo|disk|offline|unreachable|disconnected|reconnect|choose|decide|decision|(?:log(?:ged)?|sign(?:ed)?)[\s-]?in|not\s+(?:installed|running)|does\s+not\s+exist)\b/i;
// Only the agent's own tools: "the tools", "every command", "the Read tool". A named kind ("Docker commands",
// "the build tools") is a thing in the world that the probe cannot vouch for.
const OWN_KIND = String.raw`(?:(?:bash|shell|read|write|edit|file|basic)[\s/]+)`;
const TOOLING_SUBJECT = new RegExp(
  String.raw`(?:^[\s#*>-]*|[,:;(–—]\s*|\b(?:all|my|the|these|of|from|and|but|because|since|that|own)\s+)` +
  String.raw`(?:${OWN_KIND}*(?:tools|tooling|toolchain|harness|bash|shell|commands|reads|writes|(?:tool|command)\s+(?:calls?|execution|outputs?|results?))|${OWN_KIND}+tool)\b` +
  String.raw`|\b(?:every|each|any)\s+${OWN_KIND}*(?:tool|command|read|write)\b`,
  'i',
);
const TOOLING_SYMPTOM =
  /\b(?:(?:non-?|un)responsive|(?:not|\w+n['’]t)\s+(?:working|responding)|stopped\s+(?:working|responding)|dead|broken|wedged|degraded|synthetic|hallucinat\w*|no\s+output|empty\s+(?:outputs?|results?|responses?)|return\w*\s+(?:nothing|empty)|(?:outputs?|results?|reads)\s+(?:\w+\s+){0,3}empty)\b/i;
// The claim has to end there: "cannot read files under /srv" names a place, not dead tools.
const CANNOT_USE_TOOLS =
  /\b(?:cannot|can['’]t|unable\s+to)\s+(?:read|run|write|execute)\s+(?:anything|(?:any\s+)?(?:files|commands|tools)|any\s+(?:file|command|tool))(?=\s*(?:$|[.,;!]|(?:at\s+all|any\s?more|in\s+this\s+(?:session|environment))\b))/i;

/**
 * True when a block says the agent's own tools are broken, which the liveness
 * probe can disprove. Anything else, and any block that asks a question or
 * names something a person has to supply, goes to a person: a wrong "false"
 * costs one pause, while a wrong "true" throws the question away.
 */
export function isToolchainClassBlock(message: string): boolean {
  if (NEEDS_A_PERSON.test(message)) return false;
  return message
    .split(/[.!;]\s+|\n\s*(?=[-*#\n])/)
    .some((sentence) =>
      (TOOLING_SUBJECT.test(sentence) && TOOLING_SYMPTOM.test(sentence)) || CANNOT_USE_TOOLS.test(sentence));
}

/** The round before this one was overruled too, so a second block has to reach a person. */
export function wasBlockOverruledLastRound(
  state: Pick<LoopState, 'blockOverruledAtIteration' | 'totalIterations'>,
): boolean {
  return state.blockOverruledAtIteration === state.totalIterations - 1;
}

export async function runWorkspaceLivenessProbe(
  workspaceCwd: string,
  timeoutMs: number,
): Promise<{ alive: boolean; detail: string }> {
  const details: string[] = [];
  let execOk = false;
  let fsOk = false;

  try {
    // The probe answers "can this workspace exec a child process at all", so
    // it must NOT spawn `process.execPath`: in the packaged app that is the
    // Electron binary, and with the RunAsNode fuse disabled (see
    // scripts/set-electron-fuses.js) ELECTRON_RUN_AS_NODE is silently ignored
    // - the spawn boots a full second Electron app instead of a Node
    // interpreter (2026-06 helper crash storm). A platform echo binary tests
    // exec capability without depending on fuse state.
    const probe =
      process.platform === 'win32'
        ? { file: process.env['comspec'] ?? 'cmd.exe', args: ['/d', '/s', '/c', 'echo AIO_PROBE_OK'] }
        : { file: '/bin/echo', args: ['AIO_PROBE_OK'] };
    const { stdout } = await execFileAsync(probe.file, probe.args, {
      cwd: workspaceCwd,
      timeout: timeoutMs,
    });
    execOk = stdout.includes('AIO_PROBE_OK');
    details.push(execOk ? 'exec=ok' : 'exec=unexpected-output');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    details.push(`exec=fail:${reason}`);
  }

  try {
    const fs = await import('node:fs/promises');
    const packageJsonPath = path.join(workspaceCwd, 'package.json');
    try {
      await fs.readFile(packageJsonPath, 'utf8');
      fsOk = true;
      details.push('fs=read:package.json');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        const entries = await fs.readdir(workspaceCwd);
        fsOk = entries.length > 0;
        details.push(fsOk ? `fs=readdir:${entries.length}` : 'fs=readdir:empty');
      } else {
        throw err;
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    details.push(`fs=fail:${reason}`);
  }

  return { alive: execOk && fsOk, detail: details.join('; ') };
}

/**
 * True when an iteration invocation error is a circuit-breaker rejection
 * (`Circuit breaker '<name>' is OPEN`, thrown by CircuitBreaker.execute when the
 * circuit is open). This is a *transient, self-healing* condition — the breaker
 * reopens to HALF_OPEN after its reset window — so the loop must back off and
 * retry rather than treat it as a degraded iteration or a fatal error. Matching
 * is on the stable message shape emitted by `core/circuit-breaker.ts`.
 */
export function isCircuitBreakerOpenError(invocationError: string | null | undefined): boolean {
  if (!invocationError) return false;
  return /circuit breaker\b.*\bis open\b/i.test(invocationError);
}

export function classifyDegradedIteration(
  childResult: DegradedIterationChildResult | null,
  invocationError: string | null,
): DegradedIterationKind | null {
  if (!childResult) {
    return invocationError ? 'invocation-error' : null;
  }
  // A structured plan-limit rejection (e.g. Claude's 429 `result`, often with no
  // assistant text) is not a degraded turn: retrying on the same account only
  // fails again. The provider-limit handling after the retry loop owns it.
  if (childResult.providerQuotaExhausted === true) return null;
  // A3: adapter-layer degraded classification takes priority over the void check
  // so the retry loop knows the root cause. Only fires when the feature flag was
  // on during the iteration; all DegradedReason values warrant a fresh-session retry.
  if (childResult.degradedReason) {
    return 'adapter-degraded';
  }
  const noOutput = childResult.output.trim().length === 0;
  const noWork = childResult.filesChanged.length === 0 && childResult.toolCalls.length === 0;
  if (noOutput && noWork) return 'void-iteration';
  // A CLI whose transport failed prints the failure as the assistant turn and
  // exits 0 (`Error: RetriableError: [unavailable] getaddrinfo ENOTFOUND …`).
  // That is non-empty, so it escapes the void check — and without this branch it
  // is counted as a real turn, which lets a brief outage burn sub-second
  // iterations straight through the cap. Requires no work at all, so a turn that
  // reported a transport error *and* did something is untouched.
  if (noWork && isTransportFailureOnlyOutput(childResult.output)) return 'transport-failure';
  return null;
}
