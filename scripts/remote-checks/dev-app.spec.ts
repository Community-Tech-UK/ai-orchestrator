import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import ts from 'typescript';
import { afterAll, afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { WebSocketServer } from 'ws';
import { createServer as createHttpServer, type Server } from 'node:http';
import { freePort } from './free-port.testing';
import { REAL_POWERSHELL, realPowerShell } from './real-powershell.testing';

const require = createRequire(import.meta.url);
const { prepareOwner } = require('./live-test-copy.js') as { prepareOwner(options: Record<string, unknown>): unknown };
const codexPin = require('./codex-pin.js') as { place(folder: string, data: string, deps: { job: string }): { target: string } };
interface Load { load: number; cores: number; copies: number; limit: number }
const { main, parse, readSecretPipe, validCaCertificate, nameBuildByContent, PENDING_BUILD_ID } = require('./dev-app.js') as {
  validCaCertificate(base64: unknown): boolean;
  nameBuildByContent(built: Buffer): Buffer;
  PENDING_BUILD_ID: string;
  readSecretPipe(input: Readable & { isTTY?: boolean }, timeoutMs?: number, what?: string): Promise<Buffer>;
  main(argv: string[], options: {
    cwd?: string; env?: NodeJS.ProcessEnv; write?: (text: string) => void; commonDir?: string;
    browserOn?: (port: number, waitMs?: number) => Promise<string | null>; localLoad?: () => Load; secretInput?: Readable & { isTTY?: boolean };
    evaluate?: (port: number, expression: string) => Promise<unknown>; buildBundle?: (write: (text: string) => void, root: string) => Buffer | null;
    packExtension?: (write: (text: string) => void, root: string) => Buffer | null;
    checkoutState?: (write: (text: string) => void, root: string) => { commit: string; uncommittedChanges: boolean } | null;
  }): Promise<number>;
  parse(argv: string[]): { action: string; options: { port: number | null; data: string | null; command: string[]; mode: string; needs: string[]; checkedTree: string | null; pcOnly: boolean; coordinatorPort: number | null; after: number; codexLoginIdentity: string | null; remoteChecks: boolean; checkoutProgram: boolean; tls: boolean; fakeKeys: string[]; claudeSignIns: string[]; codexPin: string | null; linuxSpace: string | null; macOnly: boolean; remoteOnly: boolean } };
};

const LIMIT = 60_000;
/** The job id the stand-in far script gives every copy it makes or joins, in each result line after that. */
const JOB = '0123456789abcdef'.repeat(2);
const JOB2 = 'fedcba9876543210'.repeat(2);
/** The id dev-app.js makes for each worker-start (32 hex digits), as the far script is given it in these tests. */
const WORKER_START_ID = 'abcdef0123456789'.repeat(2);
/** The browser id the stand-in far end names for the copy it holds, and the stand-in port here answers for by default. */
const BROWSER = '0f2a9c1e-1d2b-4c3d-8e4f-5a6b7c8d9e0f';
/** Another browser's id: a different Harness answering on the same port. */
const OTHER_BROWSER = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
// The node of the earlier worker the Windows stand-in that replaces workers begins with (later ones are the nodes each start gives it).
const REPLACED_FIRST = 'cccccccc-1111-4222-8333-dddddddddddd';
/**
 * Public certificates of a throwaway authority (no key is kept anywhere) and of a leaf it signed, for the link check's answer:
 * a worker may be given an authority only, never a leaf.
 */
const AUTHORITY_PEM = `-----BEGIN CERTIFICATE-----
MIIDBTCCAe2gAwIBAgIUMi0wOcuXwxyaPxF7aS01NhJmZTUwDQYJKoZIhvcNAQEL
BQAwKTEnMCUGA1UEAwweYWlvLXNwZWMtcGxhY2Vob2xkZXItYXV0aG9yaXR5MCAX
DTI2MTIxNDA2NDcxNVoYDzIxMjYxMTIwMDY0NzE1WjApMScwJQYDVQQDDB5haW8t
c3BlYy1wbGFjZWhvbGRlci1hdXRob3JpdHkwggEiMA0GCSqGSIb3DQEBAQUAA4IB
DwAwggEKAoIBAQDnM97Yqv3ZMCbK3kMjbQ/wC/tBcBV2TEJuLOk9WNyIRbWt2qGJ
H2ntOEBBD0oWjwxOySdslvRaFaNVprt4EdEkqx3Edstz3/uiFI/TLApkITEaC6dW
uSE92/HfYBYq6wbBP8OCFSBmIJDrGrX+cTo1atOKoQzRzCEtlxM077Z31RpxeQNc
jk0dIEwZla7+r9dmPGGvqszUS55qdyI1VRieyhBIQKP27wrdIi+UWgQzS6RND0W6
vbtzO9y55JPP2UBMDgHo0M5tMsjdJbB/dP5v2y3tlBelEyd6rz+LHna5EJP/ygG9
I2hqfrM5IK6LBImRotef2Z+xgWrq6/eNXeMlAgMBAAGjIzAhMA8GA1UdEwEB/wQF
MAMBAf8wDgYDVR0PAQH/BAQDAgEGMA0GCSqGSIb3DQEBCwUAA4IBAQDZ/A9dqvd+
Fx3MSstZkFHQPZVPbVYCblKws4Gzpm+NUkoCS0sxwDtDiXoytkTlq7L3W2ik73XC
rz/PZNPR6wDQ9SGngo5JHkM+EqI84NOnRdrvKHfQkZ7QssT5oNeImiE3Y6f/ugXi
8o0eE90yk6ssBhVS+nnPcuo7lcY++RMdHzOoJ1VfBdsJvPIZ/9YpRlVvmPrLu5nR
xPL0ErZ1rapeVuO+bRPUFZKDs0EQcAaBnoKr9qrIZTxWJ7l8eVYnmE09VzfRpf5N
tDTxCwMccUTKhOXG+S4/HdCC/+YnXBu9M/2BB0XiIkq/WGLF3H5YXBtYUwH7x3BT
KyymA7FxT+WN
-----END CERTIFICATE-----
`;
const LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIDFTCCAf2gAwIBAgIUVy2QiZckOmy71iMyyLbfEl8rzoQwDQYJKoZIhvcNAQEL
BQAwKTEnMCUGA1UEAwweYWlvLXNwZWMtcGxhY2Vob2xkZXItYXV0aG9yaXR5MCAX
DTI2MTIxNDA2NDcxNVoYDzIxMjYxMTIwMDY0NzE1WjAkMSIwIAYDVQQDDBlhaW8t
c3BlYy1wbGFjZWhvbGRlci1sZWFmMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIB
CgKCAQEAyhzA3c7zYmNumQrmXGiYgTrXnBe3kToI+HW8y3x43BBDhkbCmgOIOsRw
AJLO83CLV7l74rWviCXJWEHBKwkt6GbllSePNzxksw7hKweXQFGkWs0G00hT61g3
gpNvByb1YKVDcVw1EALgMLBoBRkH1XXvGbpe2fRQ6Rq5AHmLXK4GvxFZvvJGC6Gg
CP2WfemH9KXf+DlpMza2UeeYvt5tesqz+Ah8J+21Q7qkMSW2aAj0DdTVLe3Xg8dE
2SnOgPDDgQaKQLAdLKbxVdLUzKk4+bQoaAOx+ktHVp/Szg2jWEckkO5P3XmE4zAO
S+Ep5aFO5KppxUY9gn+xhfPjZ69MzwIDAQABozgwNjAJBgNVHRMEAjAAMBMGA1Ud
JQQMMAoGCCsGAQUFBwMBMBQGA1UdEQQNMAuCCWxvY2FsaG9zdDANBgkqhkiG9w0B
AQsFAAOCAQEAtmJvFsw6GWD33GLiYQSoIRcwmjkGF0tUPbzTQ6YhVf40cXx2BhAu
lm/09ZdcDZfp2KTq3+iSJXBiFtlZPafSJfqvn8OeU++bmMndDbRNuFbHGuK60b3s
guejEOr95JkUJoyf/j3QnqBiJpDktoEfUNhGKX26rgwOo0eIT6cxOp+yIrvX861a
CCdx0q/eq8phH0oIOpasP0mexP8imNu9yeHDdlNJY1UkOt7MiCtnpUnK68qTgPW6
UrNGefFkNC4ohEd8Svh9E7QgLNV1LgWJ25vmGe5iwOzF7idml8F2FLr05qLHkQvT
G8yAn3gP9DHU2tMO8htDYP8qO39t+e4BLA==
-----END CERTIFICATE-----
`;
const AUTHORITY_B64 = Buffer.from(AUTHORITY_PEM).toString('base64');

// Stopping a worker takes its key off the list of logins this computer accepts. The scripts run here for real, so they get a
// list of their own: on the real one, test runs side by side locked every test run out of the Windows PC on 15 Dec 2026.
const LOGINS = mkdtempSync(join(tmpdir(), 'dev-app-logins-'));
process.env['AIO_WINWORKER_AUTHORIZED_KEYS'] = join(LOGINS, 'authorized_keys');
afterAll(() => rmSync(LOGINS, { recursive: true, force: true }));

/** What a build of the worker program gives in these tests: the real build is a minute of work and a download. */
const WORKER_PROGRAM = Buffer.from('#!/usr/bin/env node\n// worker program built from this checkout\n');
const CHECKOUT = { commit: '0123456789abcdef0123456789abcdef01234567', uncommittedChanges: false };
const STAY_HERE = 75;
const QUIET: Load = { load: 1, cores: 10, copies: 0, limit: 3 };
const LOADED: Load = { load: 40, cores: 10, copies: 0, limit: 3 };

/**
 * Stands in for `ssh` to the test machines. `bases` and `receive` go to the real remote-run.sh, so the snapshot really
 * travels; the dev-app commands are acted out per scenario. A scenario ending `-<host>` applies to that host only.
 * `devapp-load` answers from `load-<host>` (quiet, with no copy there, when there is none; a `job` in it is the port's
 * folder's job id when no live copy names one; a `load-garbled-<host>` file makes it exit 0 with no result line, a
 * `load-fails-<host>` file makes the far command fail (exit 1, no result line), and a `load-partial-<host>` file gives a
 * result line with only the load), and a `load-<host>.next`
 * replaces it after one look. A script in `after-look-<host>` runs once, after that host's first look. A copy that
 * started (or whose start lost its connection) is kept in `copy-<host>` until a stop, and `devapp-load` reports it.
 * `devapp-providers` answers with the result line in `tools-<host>` (nothing installed when there is none), a
 * `tools-<host>.next` replacing it after one look, and an `ask-fails-<host>` file makes the next ask fail once.
 */
const FAKE_SSH = String.raw`#!/bin/bash
# The commands run with this process's environment, not the one given to main(), so the fake finds its folder itself.
FAKE_DIR="$(cd "$(dirname "$0")" && pwd)"
cmd="${'$'}{!#}"
host="${'$'}{@: -2:1}"
echo "$host: $cmd" >> "$FAKE_DIR/ssh.log"
scenario="$(cat "$FAKE_DIR/scenario")"
cd "$FAKE_DIR/home" || exit 255
case "$scenario" in unreachable | "unreachable-$host") exit 255 ;; esac
case "$cmd" in
  *' devapp-load '*)
    bash -c "${'$'}{cmd% && bash *}" || exit 1
    [ -f "$FAKE_DIR/load-garbled-$host" ] && { echo 'devapp-load: no result'; exit 0; }
    [ -f "$FAKE_DIR/load-fails-$host" ] && { echo 'devapp-load: failed' >&2; exit 1; }
    # A silent-load-<host> file: the connection ends cleanly with no result line.
    [ -f "$FAKE_DIR/silent-load-$host" ] && exit 0
    load='{"load":1,"cores":10,"copies":0,"limit":3}'
    [ -f "$FAKE_DIR/load-$host" ] && load="$(cat "$FAKE_DIR/load-$host")"
    [ -f "$FAKE_DIR/load-partial-$host" ] && { echo "AIO_REMOTE_RESULT $load"; exit 0; }
    [ -f "$FAKE_DIR/load-$host.next" ] && mv "$FAKE_DIR/load-$host.next" "$FAKE_DIR/load-$host"
    [ -f "$FAKE_DIR/after-look-$host" ] && { bash "$FAKE_DIR/after-look-$host"; rm -f "$FAKE_DIR/after-look-$host"; }
    copy=null
    kept=
    [ -f "$FAKE_DIR/copy-$host" ] && { copy="$(cat "$FAKE_DIR/copy-$host")"; kept=',"kept":true'; }
    # A load file may say itself whether the port's folder is there; otherwise it is there while a copy is.
    case "$load" in *'"kept"'*) kept= ;; *) [ -n "$kept" ] || kept=',"kept":false' ;; esac
    # A live copy's job id is also the port's, as the real one says; a load file may name one for a folder alone.
    job="$(printf '%s' "$copy" | sed -n 's/.*"job":"\([0-9a-f]\{32\}\)".*/\1/p')"
    [ -n "$job" ] && job=",\"job\":\"$job\""
    echo "AIO_REMOTE_RESULT ${'$'}{load%\}},\"copy\":$copy$kept$job}"
    ;;
  *' devapp-providers')
    bash -c "${'$'}{cmd% && bash *}" || exit 1
    if [ -f "$FAKE_DIR/ask-fails-$host" ]; then rm -f "$FAKE_DIR/ask-fails-$host"; exit 255; fi
    tools='{"installed":[]}'
    [ -f "$FAKE_DIR/tools-$host" ] && tools="$(cat "$FAKE_DIR/tools-$host")"
    [ -f "$FAKE_DIR/tools-$host.next" ] && mv "$FAKE_DIR/tools-$host.next" "$FAKE_DIR/tools-$host"
    echo "AIO_REMOTE_RESULT $tools"
    ;;
  # Which sign-in folders the computer has: the names in sign-ins-<host>, or every name asked for when there is no file.
  *' devapp-sign-ins '*)
    bash -c "${'$'}{cmd% && bash *}" || exit 1
    if [ -f "$FAKE_DIR/ask-fails-$host" ]; then rm -f "$FAKE_DIR/ask-fails-$host"; exit 255; fi
    wanted="${'$'}{cmd##* devapp-sign-ins }"
    have="${'$'}{wanted//,/ }"
    [ -f "$FAKE_DIR/sign-ins-$host" ] && have="$(cat "$FAKE_DIR/sign-ins-$host")"
    present=true
    for name in ${'$'}{wanted//,/ }; do [[ " $have " == *" $name "* ]] || present=false; done
    echo "AIO_REMOTE_RESULT {\"present\":$present,\"names\":\"$have\"}"
    ;;
  *' devapp-start '*)
    cat > "$FAKE_DIR/start-data"
    set -- ${'$'}{cmd#* devapp-start }
    # In new-job another start replaced the copy since this checkout's last one, so the copy there now has another job id.
    job=${JOB}
    [ "$scenario" = new-job ] && job=${JOB2}
    record="$(printf '{"tree":"%s","data":"%s","mode":"%s","fakeKeys":"%s","codexPin":"%s","claudeSignIns":"%s","job":"%s"}' "$(git -C remote-checks/repo.git rev-parse "$2^{tree}")" \
      "$(cat "$FAKE_DIR/start-data")" "$3" "${'$'}{5:-none}" "${'$'}{7:-none}" "${'$'}{8:-}" "$job")"
    # As the real script does, a start with sign-in folders is refused rather than replace a copy of its data folder.
    if [ -n "${'$'}{8:-}" ] && [ -f "$FAKE_DIR/copy-$host" ] && [ "$(cat "$FAKE_DIR/copy-$host")" != "$record" ] &&
      grep -qF "\"data\":\"$(cat "$FAKE_DIR/start-data")\"" "$FAKE_DIR/copy-$host"; then
      echo 'AIO_REMOTE_RESULT {"status":"refused","reason":"this data folder already has a copy here, which a start with sign-in folders never replaces"}'
      exit 0
    fi
    echo "[dev app] building on $host"
    case "$scenario" in pass | lost | replaced | replaced-after-ready | replaced-other-held | new-job) printf '%s' "$record" > "$FAKE_DIR/copy-$host" ;; esac
    # A script in during-start-<host> runs once while that host builds, for a change there or elsewhere in the meantime.
    [ -f "$FAKE_DIR/during-start-$host" ] && { bash "$FAKE_DIR/during-start-$host"; rm -f "$FAKE_DIR/during-start-$host"; }
    case "$scenario" in
      busy | "busy-$host") echo 'AIO_REMOTE_RESULT {"status":"busy","reason":"the test Mac already runs as many Harness copies as it takes"}' ;;
      # Every result after the far side made or joined a copy carries its job id; failed-early fails before it made one.
      failed | failed-cleanup) echo "AIO_REMOTE_RESULT {\"status\":\"failed\",\"reason\":\"npm run build:main failed\",\"job\":\"${JOB}\"}" ;;
      failed-early) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the snapshot was not received"}' ;;
      # Another start replaced this one's copy on the port while it built: the copy there now is the newer one's.
      replaced) echo "AIO_REMOTE_RESULT {\"status\":\"failed\",\"reason\":\"another start replaced this copy while it started\",\"job\":\"${JOB}\"}" ;;
      refused) echo 'AIO_REMOTE_RESULT {"status":"refused","reason":"this computer has no Claude sign-in folder of that name"}' ;;
      taken) echo 'AIO_REMOTE_RESULT {"status":"taken","reason":"another live test already has a Harness copy on that debugging port"}' ;;
      lost) exit 255 ;;
      # A pinned copy's ready line carries what the job read back of its Codex; pin-stale is a protocol built by another version,
      # pin-silent a pinned copy's ready line without it. no-job is a ready line without the copy's job id.
      no-job) echo 'AIO_REMOTE_RESULT {"status":"ready","reason":""}' ;;
      *)
        pin="${'$'}{7:-none}"
        stamp="codex-cli $pin"
        [ "$scenario" = pin-stale ] && stamp='codex-cli 0.178.0'
        [ "$scenario" = pin-silent ] && pin=none
        if [ "$pin" = none ]; then echo "AIO_REMOTE_RESULT {\"status\":\"ready\",\"reason\":\"\",\"job\":\"$job\"}"
        else echo "AIO_REMOTE_RESULT {\"status\":\"ready\",\"reason\":\"\",\"codexPin\":{\"requested\":\"$pin\",\"cli\":\"codex-cli $pin\",\"protocolStamp\":\"$stamp\",\"protocolCheck\":\"current\",\"matches\":true},\"job\":\"$job\"}"; fi ;;
    esac
    ;;
  # The test Mac's answer to which address a worker elsewhere reaches its copy at: the result line in coordinator-<host>
  # (an empty file is no answer), or a Tailscale address that listens when there is none.
  *' devapp-coordinator '*)
    if [ -f "$FAKE_DIR/coordinator-$host" ]; then cat "$FAKE_DIR/coordinator-$host"
    else echo 'AIO_REMOTE_RESULT {"status":"listening","address":"100.101.102.103"}'; fi ;;
  # The copy's own shell: the command arrives on stdin. The disposable worker's link check answers from check-link-<host> (its
  # exit code from check-link-code-<host>); a verified link at the address asked for, with the authority's public certificate, when
  # there is none. Any other command runs as before.
  *' devapp-shell '*)
    input="$(cat)"
    case "$input" in
      *check-link*)
        echo "$input" >> "$FAKE_DIR/shell.log"
        if [ -f "$FAKE_DIR/check-link-$host" ]; then cat "$FAKE_DIR/check-link-$host"
        else
          address="${'$'}{input##*--tailnet-address }"
          printf 'AIO_DISPOSABLE_WORKER_RECEIPT {"action":"check-link","address":"%s","coordinatorPort":49791,"verifiedTls":true,"ca":"%s"}\n' "$address" "$(cat "$FAKE_DIR/ca-b64")"
        fi
        [ -f "$FAKE_DIR/check-link-code-$host" ] && exit "$(cat "$FAKE_DIR/check-link-code-$host")"
        exit 0 ;;
      *) printf '%s\n' "$input" | exec bash -c "$cmd" ;;
    esac ;;
  # The worker's answers come from worker-scenario, apart from the copy's. The token is read from stdin, as the real one is.
  *' devapp-worker-start '*)
    cat > "$FAKE_DIR/worker-token"
    # The worker id this start made, which the PC keeps until the worker is stopped, as the real far script does; a start
    # turned down before that (refused: the worker's lock is held; cut-early: the line drops first) leaves the earlier start's.
    # A script in during-worker-start runs once first: what a stop does while this start is on its way.
    [ -f "$FAKE_DIR/during-worker-start" ] && { bash "$FAKE_DIR/during-worker-start"; rm -f "$FAKE_DIR/during-worker-start"; }
    set -- ${'$'}{cmd#* devapp-worker-start }
    case "$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null)" in
      refused) echo 'AIO_REMOTE_RESULT {"status":"busy","reason":"another start or stop of that worker is running"}'; exit 0 ;;
      cut-early) exit 255 ;;
    esac
    echo "$3" > "$FAKE_DIR/worker-id"
    case "$cmd" in *@*) policy=true ;; *) policy=false ;; esac
    case "$cmd" in *linux-space | *'linux-space tls') checks=true ;; *) checks=false ;; esac
    # A second stdin line is the stand-in Claude, which only a stand-in worker is sent; a verified link adds a last one, the authority's certificate.
    lines="$(wc -l < "$FAKE_DIR/worker-token")"
    tlsfields=''
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    # A checkout program worker is also sent the program as a second line, which is no stand-in.
    checkoutfields=''
    case "$cmd" in *checkout-program)
      lines=$((lines - 1))
      case "$worker" in
        checkout-unreported) ;;
        checkout-relay-changed) checkoutfields=',"checkoutProgram":true,"installedRelayUnchanged":false' ;;
        *) checkoutfields=',"checkoutProgram":true,"installedRelayUnchanged":true' ;;
      esac ;;
    esac
    case "$cmd" in *' tls' | *' tls - checkout-program')
      lines=$((lines - 1))
      case "$worker" in
        tls-unreported) ;;
        tls-wrong-url) tlsfields=',"tls":true,"tlsEnforced":true,"coordinatorUrl":"ws://100.101.102.103:49791"' ;;
        tls-unenforced) tlsfields=',"tls":true,"coordinatorUrl":"wss://100.101.102.103:49791"' ;;
        *) tlsfields=',"tls":true,"tlsEnforced":true,"coordinatorUrl":"wss://100.101.102.103:49791"' ;;
      esac ;;
    esac
    if [ "$lines" -ge 2 ]; then standin=true; else standin=false; fi
    # A worker with a test browser reports its own host entry, that the real workers' entries were not changed, and the hash of the
    # browser extension it was sent (the last line, or the one before the certificate), as the real Windows side does.
    browserfields=''
    case "$cmd" in *test-browser*)
      ext="$(tail -n 1 "$FAKE_DIR/worker-token")"
      case "$cmd" in *' tls test-browser') ext="$(tail -n 2 "$FAKE_DIR/worker-token" | head -n 1)" ;; esac
      exthash="$(printf '%s' "$ext" | node -e 'const b = []; process.stdin.on("data", c => b.push(c)).on("end", () => process.stdout.write(require("crypto").createHash("sha256").update(Buffer.from(Buffer.concat(b).toString(), "base64")).digest("hex")))')"
      [ "$worker" = browser-other-extension ] && exthash=0000000000000000000000000000000000000000000000000000000000000000
      browserfields=',"testBrowser":true,"hostKeys":["com.ai_orchestrator.browser_gateway_relay_test_0123456789ab"],"installedRelayUnchanged":true,"extensionSha256":"'"$exthash"'"'
      case "$worker" in
        browser-relay-changed) browserfields=',"testBrowser":true,"hostKeys":["com.ai_orchestrator.browser_gateway_relay_test_0123456789ab"],"installedRelayUnchanged":false,"extensionSha256":"'"$exthash"'"' ;;
        browser-no-entry) browserfields=',"testBrowser":true,"hostKeys":[],"installedRelayUnchanged":true,"extensionSha256":"'"$exthash"'"' ;;
      esac ;;
    esac
    # A start that ended an earlier worker for the port names that worker's node, as the real Windows side does, and the far
    # script lists it with any other earlier node it still holds for the port.
    replacedfields=''
    [ "$worker" = replaced ] && replacedfields=',"replacedNodeId":"99999999-8888-4777-8666-555555555555","replacedNodeIds":["99999999-8888-4777-8666-555555555555"]'
    case "$worker" in
      lost | lost-unclean | lost-busy | lost-replaced) exit 255 ;;
      fails-replaced) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","replacedNodeId":"99999999-8888-4777-8666-555555555555","replacedNodeIds":["99999999-8888-4777-8666-555555555555"]}' ;;
      fails) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
      fails-unclean) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":false,"folderGone":true}' ;;
      cut-relay-changed) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the start was cut off or ran too long, so it was removed again","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","installedRelayUnchanged":false}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"ready","joined":false,"nodeId":"11111111-2222-4333-8444-555555555555","name":"lt-disposable-windows-worker","folder":"C:\\Temp\\aio-lt-winworker-9","workspace":"C:\\Temp\\aio-lt-winworker-9\\work","pid":42,"codexLoginPolicy":'"$policy"',"claudeStandIn":'"$standin"',"remoteChecks":'"$checks$tlsfields$browserfields$checkoutfields$replacedfields"'}' ;;
    esac
    ;;
  *' devapp-worker-hold '*)
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    case "$worker" in
      lost) exit 255 ;;
      hold-unclean) echo 'AIO_REMOTE_RESULT {"status":"held","processGone":false,"nodeId":"11111111-2222-4333-8444-555555555555","folder":"C:\\Temp\\aio-lt-winworker-9"}' ;;
      none) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"there is no worker here for that port"}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"held","processGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","folder":"C:\\Temp\\aio-lt-winworker-9"}' ;;
    esac
    ;;
  *' devapp-worker-resume '*)
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    case "$worker" in
      lost) exit 255 ;;
      resume-fails) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
      resume-joined) echo 'AIO_REMOTE_RESULT {"status":"resumed","joined":true,"nodeId":"11111111-2222-4333-8444-555555555555","folder":"C:\\Temp\\aio-lt-winworker-9"}' ;;
      resume-no-node) echo 'AIO_REMOTE_RESULT {"status":"resumed","joined":false,"nodeId":null,"folder":"C:\\Temp\\aio-lt-winworker-9","pid":43}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"resumed","joined":false,"nodeId":"11111111-2222-4333-8444-555555555555","folder":"C:\\Temp\\aio-lt-winworker-9","pid":43}' ;;
    esac
    ;;
  *' devapp-worker-linux-space '*)
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    set -- ${'$'}{cmd#* devapp-worker-linux-space }
    case "$worker:$2" in
      lost:*) exit 255 ;;
      no-checks:*) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"that worker was not started with --remote-checks, so it has no test-machine config of its own"}' ;;
      switch-unapplied:off) echo 'AIO_REMOTE_RESULT {"status":"linux-space","testRuns":true,"label":"the Windows PC\u0027s Linux space"}' ;;
      *:off) echo 'AIO_REMOTE_RESULT {"status":"linux-space","testRuns":false,"label":"the Windows PC\u0027s Linux space"}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"linux-space","testRuns":true,"label":"the Windows PC\u0027s Linux space"}' ;;
    esac
    ;;
  # A stop naming another worker id than the PC keeps finds another start's worker, and leaves it, naming that start, as the
  # real one does; with no id kept there is no worker of that start ("none"). A script in during-worker-stop runs once first:
  # what a newer worker start does here meanwhile.
  *' devapp-worker-stop '*)
    [ -f "$FAKE_DIR/during-worker-stop" ] && { bash "$FAKE_DIR/during-worker-stop"; rm -f "$FAKE_DIR/during-worker-stop"; }
    set -- ${'$'}{cmd#* devapp-worker-stop }
    if [ -n "${'$'}{2:-}" ] && [ ! -f "$FAKE_DIR/worker-id" ]; then
      # Once a stop has found the worker gone, the real far script names its saved node again (until the copy goes).
      node=''
      [ -f "$FAKE_DIR/stopped-node" ] && node=",\"nodeId\":\"$(cat "$FAKE_DIR/stopped-node")\""
      echo 'AIO_REMOTE_RESULT {"status":"none","reason":"there is no worker of that start here"'"$node"'}'; exit 0
    fi
    if [ -n "${'$'}{2:-}" ] && [ "$(cat "$FAKE_DIR/worker-id")" != "$2" ]; then
      echo 'AIO_REMOTE_RESULT {"status":"left","reason":"the worker on that port is another start'"'"'s, so it was left alone","worker":"'"$(cat "$FAKE_DIR/worker-id")"'"}'; exit 0
    fi
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    case "$worker" in
      lost-busy) if [ -e "$FAKE_DIR/busy-seen" ]; then echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":null}'
                 else touch "$FAKE_DIR/busy-seen"; echo 'AIO_REMOTE_RESULT {"status":"busy","reason":"another start or stop of that worker is running"}'; fi ;;
      unclean | lost-unclean) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":false,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
      none) echo 'AIO_REMOTE_RESULT {"status":"none","reason":"this computer has no Windows side, so there is nothing to stop"}' ;;
      no-powershell) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"PowerShell on the Windows side cannot be reached just now, so the worker made here for that port could not be stopped; its marks are kept and the next stop or tidy here tries again"}' ;;
      stop-relay-changed) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","registryGone":true,"installedRelayUnchanged":false}' ;;
      # An earlier worker's node no answer has carried to the caller yet (a start cut off, or whose answer was lost), as the far script names it.
      stop-replaced | lost-replaced) rm -f "$FAKE_DIR/worker-id"; echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","replacedNodeIds":["99999999-8888-4777-8666-555555555555"]}' ;;
      # Two starts each replaced a worker and neither answer reached the caller: the far script keeps and names both.
      stop-replaced-two) rm -f "$FAKE_DIR/worker-id"; echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","replacedNodeIds":["99999999-8888-4777-8666-555555555555","77777777-6666-4555-8444-333333333333"]}' ;;
      *) rm -f "$FAKE_DIR/worker-id"; echo 11111111-2222-4333-8444-555555555555 > "$FAKE_DIR/stopped-node"
         echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
    esac
    ;;
  # The screen reader's answers come from sr-scenario, apart from the copy's.
  *' devapp-sr '*)
    sr="$(cat "$FAKE_DIR/sr-scenario" 2>/dev/null || echo pass)"
    [ "$sr" = lost ] && exit 255
    set -- ${'$'}{cmd#* devapp-sr }
    case "$1:$sr" in
      start:refused) echo 'AIO_REMOTE_RESULT {"status":"refused","reason":"an NVDA is already running on this computer and was left alone"}' ;;
      start:failed-unclean) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the downloaded file SHA-256 differs","processGone":true,"folderGone":false}' ;;
      start:behind) echo 'AIO_REMOTE_RESULT {"status":"ready","version":"9.9","sha256":"abc","pid":42,"folder":"C:\\Users\\x\\nvda\\r1","log":"C:\\Users\\x\\nvda\\r1\\nvda.log","windowInFront":false}' ;;
      start:*) echo 'AIO_REMOTE_RESULT {"status":"ready","version":"9.9","sha256":"abc","pid":42,"folder":"C:\\Users\\x\\nvda\\r1","log":"C:\\Users\\x\\nvda\\r1\\nvda.log","windowInFront":true}' ;;
      focus:behind) echo 'AIO_REMOTE_RESULT {"status":"focused","windowInFront":false}' ;;
      focus:*) echo 'AIO_REMOTE_RESULT {"status":"focused","windowInFront":true}' ;;
      log:none) echo 'AIO_REMOTE_RESULT {"status":"none","reason":"no screen reader has been started for this copy"}' ;;
      log:*) echo 'AIO_REMOTE_RESULT {"status":"log","running":true,"total":3,"withheld":4,"after":1,"lines":["10:00:01.250 Steer button","10:00:02.500 Send this message now"]}' ;;
      stop:none) echo 'AIO_REMOTE_RESULT {"status":"none","processGone":true,"folderGone":true,"flagRestored":null}' ;;
      stop:unclean) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":false,"folderGone":false,"flagRestored":true}' ;;
      stop:deferred) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":false,"flagRestored":true,"heldBy":["electron (45368)"],"leftUntilCopyStops":true}' ;;
      stop:held) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":false,"flagRestored":true,"heldBy":["chrome (61820)"],"leftUntilCopyStops":false}' ;;
      stop:flag) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"flagRestored":false}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"flagRestored":true}' ;;
    esac
    ;;
  # A real tunnel lasts as long as the copy; this one lasts until the test ends it. In slow-tunnel the first connection
  # takes longer to say held than the test allows, as a busy far computer's can. In replaced-after-ready another start
  # replaced the copy between its ready line and the tunnel, so the far end refuses this start's job id, as the real one does.
  # In held-unnamed the far end says held without the browser it answers for. In replaced-other-held it refuses this
  # start's job id while the replacement's own tunnel says held in every tunnel log here that is not named for this copy.
  # In held-then-exit the far end says held and the connection ends at once, as one held to a copy just replaced can.
  *' devapp-hold '*)
    echo $$ >> "$FAKE_DIR/hold-pids"
    case "$scenario" in no-tunnel | no-tunnel-probe-lost) exit 255 ;; esac
    set -- ${'$'}{cmd#* devapp-hold }
    if [ "$scenario" = replaced-other-held ]; then
      for log in "$FAKE_DIR"/../remote-checks/dev-apps/*.tunnel.log; do
        case "$log" in *"$2"*) ;; *) echo 'held ${OTHER_BROWSER}' >> "$log" ;; esac
      done
      sleep 1; echo "the copy on port $1 is not the ready copy this tunnel was for"; exit 4
    fi
    if [ "$scenario" = replaced-after-ready ]; then echo "the copy on port $1 is not the ready copy this tunnel was for"; exit 4; fi
    if [ "$scenario" = slow-tunnel ] && [ ! -e "$FAKE_DIR/slow-seen" ]; then touch "$FAKE_DIR/slow-seen"; sleep 8; fi
    if [ "$scenario" = held-unnamed ]; then echo held; exec sleep 30; fi
    if [ "$scenario" = held-then-exit ]; then echo 'held ${BROWSER}'; exit 0; fi
    echo 'held ${BROWSER}'; exec sleep 30 ;;
  # Whether the copy answers on its own computer: yes, unless the test made a probe-silent file.
  *' devapp-probe '*)
    [ "$scenario" = no-tunnel-probe-lost ] && exit 255
    if [ -f "$FAKE_DIR/probe-silent" ]; then echo 'AIO_REMOTE_RESULT {"status":"silent","reason":"nothing answers on its debugging port there"}'
    else echo 'AIO_REMOTE_RESULT {"status":"answers","reason":""}'; fi ;;
  # The far script's answer to an extension comes from extend-result (an answered extension when there is none).
  *' devapp-extend '*)
    if [ -f "$FAKE_DIR/extend-result" ]; then cat "$FAKE_DIR/extend-result"
    else set -- ${'$'}{cmd#* devapp-extend }; echo "[dev app] the copy on port $1 stops by itself at 23:59 unless stopped sooner"; echo 'AIO_REMOTE_RESULT {"status":"extended","reason":""}'; fi ;;
  # The far script's answer to a reopen comes from reopen-result (an armed reopen when there is none).
  *' devapp-reopen '*)
    if [ -f "$FAKE_DIR/reopen-result" ]; then cat "$FAKE_DIR/reopen-result"
    else set -- ${'$'}{cmd#* devapp-reopen }; echo "[dev app] the copy on port $1 opens Harness again the next time it quits"; echo 'AIO_REMOTE_RESULT {"status":"armed","reason":""}'; fi ;;
  # A stop by job id after "replaced", or with a stop-left file, finds a newer copy's id on the port, so it leaves that copy
  # alone, as the real one does; with a stop-none file it finds nothing of that job. A script in during-stop runs once
  # first: what a newer start does here meanwhile.
  *' devapp-stop '*)
    [ "$scenario" = failed-cleanup ] && exit 255
    [ -f "$FAKE_DIR/during-stop" ] && { bash "$FAKE_DIR/during-stop"; rm -f "$FAKE_DIR/during-stop"; }
    set -- ${'$'}{cmd#* devapp-stop }
    if { [ "$scenario" = replaced ] || [ "$scenario" = replaced-after-ready ] || [ "$scenario" = replaced-other-held ] || [ -f "$FAKE_DIR/stop-left" ]; } && [ -n "${'$'}{2:-}" ]; then
      echo "left the copy on port $1 alone: it is not the one this stop was for"
      echo 'AIO_REMOTE_RESULT {"status":"left","reason":"another copy is on that port now"}'; exit 0
    fi
    if [ -f "$FAKE_DIR/stop-none" ] && [ -n "${'$'}{2:-}" ]; then echo "no copy of that job is left on port $1"; echo 'AIO_REMOTE_RESULT {"status":"none","reason":""}'; exit 0; fi
    rm -f "$FAKE_DIR/copy-$host"; echo "stopped the Harness copy on port $1"; echo 'AIO_REMOTE_RESULT {"status":"stopped","reason":""}' ;;
  *) exec bash -c "$cmd" ;;
esac
`;

const temps: string[] = [];
const tunnels = new Set<number>();
afterEach(() => {
  for (const pid of tunnels) {
    try { process.kill(pid); } catch { /* already gone */ }
  }
  tunnels.clear();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The job id of the copy on `port` in a far machine's folder, for a stop named as dev-app.js names one: devapp-stop takes a
 * job id or a queue owner, never a port alone. A copy the fixture made without an id is given `JOB` first, as devapp-load
 * gives one to a copy from before ids; with no folder on the port, `JOB` names nothing there.
 */
function copyJob(base: string, port: number): string {
  const dir = join(base, 'devapps/apps', String(port));
  if (!existsSync(dir)) return JOB;
  if (!existsSync(join(dir, 'job'))) writeFileSync(join(dir, 'job'), `${JOB}\n`);
  return readFileSync(join(dir, 'job'), 'utf8').trim();
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();

/**
 * `config` is the test Mac's entry. With `pc`, the Windows PC's Linux space is the file's top-level machine, as it is
 * on James's Mac, and the test Mac follows it in `moreMachines`.
 */
function setUp(config: Record<string, unknown> | null = {}, { pc = false, liveTestFiles = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-')));
  temps.push(base);
  const root = join(base, 'harness');
  const fake = join(base, 'fake');
  const dir = join(base, 'remote-checks');
  mkdirSync(root);
  mkdirSync(join(fake, 'home'), { recursive: true });
  mkdirSync(dir);
  writeFileSync(join(root, '.nvmrc'), '24\n');
  writeFileSync(join(root, 'a.ts'), 'committed\n');
  // What a checkout needs for a live-test copy; a branch cut before these landed has neither.
  if (liveTestFiles) {
    for (const file of ['scripts/remote-checks/live-test-copy.js', 'src/main/app/live-test-context.ts', 'scripts/remote-checks/codex-pin.js']) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), '// stand-in\n');
    }
  }
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  writeFileSync(join(root, 'a.ts'), 'changed, not committed\n');
  const ssh = join(fake, 'ssh');
  writeFileSync(ssh, FAKE_SSH);
  chmodSync(ssh, 0o755);
  writeFileSync(join(fake, 'ca-b64'), AUTHORITY_B64);
  if (config) {
    const mac = { host: 'far', label: 'the test Mac', ssh, platform: 'darwin', ...config };
    writeFileSync(join(dir, 'config.json'), JSON.stringify(pc
      ? { host: 'pc', label: 'the Windows PC', ssh, nodeName: 'windows-pc', useThisMac: false, moreMachines: [mac] }
      : { useThisMac: false, ...mac }));
  }
  return { base, root, fake, dir };
}

type Setup = ReturnType<typeof setUp>;
/** What the debugging port here answers for: the copy's own browser (true), nothing (false), or the browser named. */
type Answer = boolean | string;

async function run(setup: Setup, argv: string[], {
  scenario = 'pass', cwd = setup.root, answers = true as Answer | ((port: number) => Promise<Answer>), here = QUIET, localLoad = () => here, workerScenario = 'pass', srScenario = 'pass',
  secretInput = undefined as (Readable & { isTTY?: boolean }) | undefined,
  onWrite = (_text: string) => { /* optional scheduler observation */ },
  evaluate = async (_port: number, _expression: string): Promise<unknown> => 'Win32',
  env = {} as NodeJS.ProcessEnv,
  buildBundle = (_write: (text: string) => void, _root: string): Buffer | null => gzipSync(WORKER_PROGRAM),
  packExtension = undefined as ((write: (text: string) => void, root: string) => Buffer | null) | undefined,
  checkoutState = ((_write: (text: string) => void, _root: string) => ({ ...CHECKOUT })) as null | ((write: (text: string) => void, root: string) => typeof CHECKOUT | null),
} = {}) {
  writeFileSync(join(setup.fake, 'scenario'), scenario);
  writeFileSync(join(setup.fake, 'worker-scenario'), workerScenario);
  writeFileSync(join(setup.fake, 'sr-scenario'), srScenario);
  let output = '';
  const code = await main(argv, {
    cwd,
    env: { ...process.env, AIO_REMOTE_CHECKS_DIR: setup.dir, AIO_DEVAPP_RECHECK_MS: '20', ...env },
    write: (text) => { output += text; onWrite(text); },
    commonDir: join(setup.root, '.git'),
    // true answers for the copy's own browser, false is nothing answering, and a string is the browser that answers.
    browserOn: async (port: number) => {
      const answer = typeof answers === 'function' ? await answers(port) : answers;
      return answer === true ? BROWSER : answer === false ? null : answer;
    },
    localLoad,
    ...(secretInput ? { secretInput } : {}),
    evaluate,
    buildBundle,
    ...(packExtension ? { packExtension } : {}),
    ...(checkoutState ? { checkoutState } : {}),
  });
  // Most tests check only the exit code, which alone doesn't say what went wrong.
  onTestFailed(() => console.log(`dev-app ${argv.join(' ')} gave exit code ${code} and said:\n${output}`));
  const sshLog = existsSync(join(setup.fake, 'ssh.log')) ? readFileSync(join(setup.fake, 'ssh.log'), 'utf8') : '';
  const stateDir = join(setup.dir, 'dev-apps');
  for (const name of existsSync(stateDir) ? readdirSync(stateDir).filter(file => file.endsWith('.json')) : []) {
    const { tunnelPid } = JSON.parse(readFileSync(join(stateDir, name), 'utf8')) as { tunnelPid?: number };
    if (tunnelPid) tunnels.add(tunnelPid);
  }
  return { code, output, sshLog };
}

function setLoad(setup: Setup, host: string, load: Load, next?: Load) {
  writeFileSync(join(setup.fake, `load-${host}`), JSON.stringify(load));
  if (next) writeFileSync(join(setup.fake, `load-${host}.next`), JSON.stringify(next));
}

function setTools(setup: Setup, host: string, installed: string[] | string, next?: string[] | string) {
  const line = (value: string[] | string) => (typeof value === 'string' ? value : JSON.stringify({ installed: value }));
  writeFileSync(join(setup.fake, `tools-${host}`), line(installed));
  if (next) writeFileSync(join(setup.fake, `tools-${host}.next`), line(next));
}

function runLog(setup: Setup): Record<string, unknown>[] {
  const file = join(setup.dir, 'runs.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
}

describe('dev-app arguments', () => {
  it('accepts remote-only for start and rejects it as an option for other actions', () => {
    expect(parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-owned', '--remote-only']).options)
      .toMatchObject({ remoteOnly: true });
    for (const action of ['stop', 'status', 'shell']) {
      expect(() => parse([action, '--port', '9444', '--remote-only'])).toThrow(/doesn't take --remote-only/);
    }
    expect(parse(['shell', '--port', '9444', '--', 'echo', '--remote-only']).options.command)
      .toEqual(['echo', '--remote-only']);
  });
  it('only accepts bounded noninteractive signing input for explicit packaged launches', async () => {
    expect(() => parse(['start', '--port', '9877', '--data', '/tmp/aio-lt-owned', '--signing-password-stdin'])).toThrow(/packaged/);
    await expect(readSecretPipe(Object.assign(Readable.from([]), { isTTY: true }))).rejects.toThrow(/secure pipe/);
    for (const input of ['', 'x'.repeat(4097), 'placeholder']) {
      const read = readSecretPipe(Readable.from([Buffer.from(input)]));
      if (input === 'placeholder') expect((await read).toString()).toBe('placeholder');
      else await expect(read).rejects.toThrow(/1 to 4096/);
    }
    await expect(readSecretPipe(new Readable({ read() { /* no bytes */ } }), 10)).rejects.toThrow(/timed out/);
  });
  it('accepts an explicit package and a checked snapshot, refusing malformed tree identities', () => {
    expect(parse(['start', '--port', '9877', '--data', '/tmp/aio-lt-owned', '--packaged', '--checked-tree', 'a'.repeat(40)]).options)
      .toMatchObject({ mode: 'packaged', checkedTree: 'a'.repeat(40) });
    expect(() => parse(['start', '--port', '9877', '--data', '/tmp/aio-lt-owned', '--checked-tree', 'bad;tree'])).toThrow(/tree/);
    expect(() => parse(['stop', '--port', '9877', '--packaged'])).toThrow();
    expect(parse(['start', '--port', '9877', '--data', '/tmp/aio-lt-owned', '--mac']).options).toMatchObject({ macOnly: true, mode: 'dev' });
    expect(() => parse(['stop', '--port', '9877', '--mac'])).toThrow();
  });
  it('takes the AI tools a start needs from a fixed list, once each, for start only', () => {
    const start = ['start', '--port', '9877', '--data', '/tmp/aio-lt-owned'];
    expect(parse(start).options.needs).toEqual([]);
    expect(parse([...start, '--needs', 'codex,copilot,codex']).options.needs).toEqual(['codex', 'copilot']);
    expect(() => parse([...start, '--needs', 'codex,notatool'])).toThrow(/not notatool/);
    expect(() => parse([...start, '--needs', 'codex;rm'])).toThrow(/comma-separated list/);
    expect(() => parse([...start, '--needs'])).toThrow(/comma-separated list/);
    expect(() => parse([...start, '--needs', ''])).toThrow(/comma-separated list/);
    expect(() => parse(['stop', '--port', '9877', '--needs', 'codex'])).toThrow(/doesn't take --needs/);
  });
  it('takes --tls for worker-start only, and validates the authority it would send as one certificate that is an authority', () => {
    const base = ['worker-start', '--port', '9444', '--coordinator-port', '49791'];
    expect(parse(base).options.tls).toBe(false);
    expect(parse([...base, '--tls']).options.tls).toBe(true);
    for (const action of ['start', 'stop', 'worker-stop', 'worker-hold', 'worker-resume']) {
      expect(() => parse([action, '--port', '9444', '--data', '/tmp/aio-lt-owned', '--tls']), action).toThrow(/doesn't take --tls/);
    }
    expect(validCaCertificate(AUTHORITY_B64)).toBe(true);
    const text = (value: string) => Buffer.from(value).toString('base64');
    for (const bad of [
      text(LEAF_PEM), text(`${AUTHORITY_PEM}${AUTHORITY_PEM}`), text(`${AUTHORITY_PEM}-----BEGIN PRIVATE KEY-----\n${'A'.repeat(80)}\n-----END PRIVATE KEY-----\n`),
      text(AUTHORITY_PEM.replace(/CERTIFICATE/g, 'PRIVATE KEY')), text(`junk\n${AUTHORITY_PEM}`), text('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'),
      '', 'not base64!', `${AUTHORITY_B64}\n`, AUTHORITY_B64.slice(0, 120), undefined, null, 42,
    ]) expect(validCaCertificate(bad), String(bad).slice(0, 40)).toBe(false);
  });

  it('names a built worker program by its own content, so the same checkout sends the same bytes and another build another id', () => {
    const built = (code: string) => Buffer.from(`${code}\nconst a = "${PENDING_BUILD_ID}";\nconst b = "${PENDING_BUILD_ID}";\n// \u00e9\n`, 'latin1');
    const first = nameBuildByContent(built('one'));
    expect(nameBuildByContent(built('one')).equals(first)).toBe(true);
    const id = `checkout-${createHash('sha256').update(built('one')).digest('hex').slice(0, 16)}`;
    // Every place the pending id was is the content id, and every other byte is as built.
    expect(first.equals(Buffer.from(built('one').toString('latin1').replaceAll(PENDING_BUILD_ID, id), 'latin1'))).toBe(true);
    expect(first.toString('latin1')).not.toContain(PENDING_BUILD_ID);
    // The id passes the native host's own check of a build id.
    expect(id).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
    const second = nameBuildByContent(built('two'));
    expect(second.equals(first)).toBe(false);
    expect(second.toString('latin1')).not.toContain(id);
    expect(() => nameBuildByContent(Buffer.from('no id here'))).toThrow('does not carry its build id');
  });

  it('takes whole hours from 1 to 168 for extend, and nothing else does', () => {
    expect(parse(['extend', '--port', '9444', '--hours', '9']).options).toMatchObject({ port: 9444, hours: 9 });
    expect(parse(['extend', '--port', '9444', '--hours', '168']).options).toMatchObject({ hours: 168 });
    for (const hours of ['0', '169', '1.5', '-2', 'x', '009', '']) {
      expect(() => parse(['extend', '--port', '9444', '--hours', hours])).toThrow(/whole number from 1 to 168/);
    }
    expect(() => parse(['extend', '--port', '9444'])).toThrow(/needs --hours/);
    expect(() => parse(['extend', '--hours', '3'])).toThrow(/1024 to 65535/);
    expect(() => parse(['stop', '--port', '9444', '--hours', '3'])).toThrow(/doesn't take --hours/);
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-a', '--hours', '3'])).toThrow(/doesn't take --hours/);
  });
  it('takes only a port for reopen', () => {
    expect(parse(['reopen', '--port', '9444'])).toMatchObject({ action: 'reopen', options: { port: 9444 } });
    expect(() => parse(['reopen'])).toThrow(/1024 to 65535/);
    expect(() => parse(['reopen', '--port', '9444', '--hours', '3'])).toThrow(/doesn't take --hours/);
  });

  it('takes a port and a data folder of its own under /tmp/aio-lt-', () => {
    expect(parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-batch1']).options).toMatchObject({ port: 9444, data: '/tmp/aio-lt-batch1' });
    expect(() => parse(['start', '--port', '9444', '--data', '/Users/someone'])).toThrow(/\/tmp\/aio-lt-/);
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-x/../../etc'])).toThrow(/\/tmp\/aio-lt-/);
    expect(() => parse(['start', '--port', '80', '--data', '/tmp/aio-lt-a'])).toThrow(/1024 to 65535/);
    expect(() => parse(['launch'])).toThrow(/no dev-app launch/);
  });

  it('keeps everything after the options as the shell command', () => {
    expect(parse(['shell', '--port', '9444', '--', 'ls', '-la']).options.command).toEqual(['ls', '-la']);
    expect(parse(['shell', '--port', '9444', 'tail -n 5 app.log']).options.command).toEqual(['tail -n 5 app.log']);
    expect(() => parse(['shell', '--port', '9444'])).toThrow(/needs a command/);
  });
});

describe('dev-app --windows', () => {
  const windowsArgs = (port: number) => ['start', '--windows', '--port', String(port), '--data', '/tmp/aio-lt-win'];

  it('is a development copy on the PC, so it goes with neither --packaged nor --mac, nor with any other action', () => {
    expect(parse(windowsArgs(9444)).options).toMatchObject({ mode: 'windows' });
    expect(() => parse([...windowsArgs(9444), '--packaged'])).toThrow(/does not go with/);
    expect(() => parse([...windowsArgs(9444), '--mac'])).toThrow(/does not go with/);
    expect(() => parse([...windowsArgs(9444), '--needs', 'codex'])).toThrow(/does not go with/);
    expect(() => parse(['stop', '--port', '9444', '--windows'])).toThrow(/doesn't take --windows/);
  });

  it('goes to the PC, never the test Mac, asks for a Windows desktop copy and checks the platform it reports', async () => {
    const setup = setUp({}, { pc: true });
    const asked: string[] = [];
    const { code, output, sshLog } = await run(setup, windowsArgs(await freePort()), {
      evaluate: async (_port, expression) => { asked.push(expression); return 'Win32'; },
    });
    expect(code).toBe(0);
    expect(asked).toEqual(['navigator.platform']);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(output).toContain('the copy reports navigator.platform Win32');
    expect(sshLog).toMatch(/^pc: .* devapp-start \d+ [0-9a-f]+ windows 0 none none none$/m);
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
    const line = output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!;
    expect(JSON.parse(line.slice('AIO_DEV_APP_RECEIPT '.length))).toMatchObject({ computer: 'windows-pc', mode: 'windows' });
  }, LIMIT);

  it('waits for the PC rather than use this Mac or the test Mac, which cannot run Windows', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'pc', LOADED, QUIET);
    const { code, output, sshLog } = await run(setup, windowsArgs(await freePort()));
    expect(output).toContain('waiting for a remote computer that can run this copy (the Windows PC is busy');
    expect(output).not.toContain('Start Harness on this Mac');
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
  }, LIMIT);

  it('stops a copy that does not report a Windows platform, and says so, rather than call it a result', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, windowsArgs(port), { evaluate: async () => 'Linux x86_64' });
    expect(code).toBe(1);
    expect(output).toContain(`reports its platform as Linux x86_64, not Windows: stopped the Harness copy on port ${port}`);
    expect(output).not.toContain('Harness is running on');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);
});

describe('dev-app seed', () => {
  function recordCopy(setup: Setup, port: number) {
    mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
    writeFileSync(join(setup.dir, 'dev-apps', `${port}.json`), JSON.stringify({ host: 'far', port, data: '/tmp/aio-lt-win', root: setup.root }));
  }
  const reply = (value: object) => JSON.stringify(value);

  it('fills only a copy this runner started', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output } = await run(setup, ['seed', '--port', '9555'], { evaluate: async () => { throw new Error('must not be reached'); } });
    expect(code).toBe(1);
    expect(output).toContain('no copy started by this runner is on port 9555');
  });

  it('sets the first-run flag, then fills until the screens that exist have taken their fixtures', async () => {
    const setup = setUp({}, { pc: true });
    recordCopy(setup, 9556);
    const stages: string[] = [];
    let fills = 0;
    const { code, output } = await run(setup, ['seed', '--port', '9556'], {
      evaluate: async (_port, expression) => {
        const stage = /\)\("(\w+)", "fixture-"\)$/.exec(expression)![1];
        stages.push(stage);
        if (stage === 'prepare') return reply({ stage, applied: ['first-run setup marked done'], waiting: [] });
        fills += 1;
        return fills === 1
          ? reply({ stage, applied: ['AI tools shown as installed'], waiting: ['session list', 'open the Browser screen for its fixtures'] })
          : reply({ stage, applied: ['two sessions with queued messages'], waiting: ['open the Browser screen for its fixtures'] });
      },
    });
    expect(code).toBe(0);
    expect(stages).toEqual(['prepare', 'fill', 'fill']);
    expect(output).toContain('filled: first-run setup marked done');
    expect(output).toContain('filled: two sessions with queued messages');
    expect(output).toContain('not yet filled: open the Browser screen for its fixtures; run seed again once it is open');
  });

  it('says why when the screens were not built for development', async () => {
    const setup = setUp({}, { pc: true });
    recordCopy(setup, 9557);
    const { code, output } = await run(setup, ['seed', '--port', '9557'], {
      evaluate: async (_port, expression) => reply(/"prepare"/.test(expression)
        ? { stage: 'prepare', applied: [], waiting: [] }
        : { stage: 'fill', applied: [], waiting: [], error: 'these screens were not built for development (no window.ng), so they cannot be filled in' }),
    });
    expect(code).toBe(1);
    expect(output).toContain('could not fill the copy\'s screens: these screens were not built for development');
  });
});

describe('dev-app start', () => {
  it('runs the exact checked index tree and reports actual packaged provenance', async () => {
    // The test Mac has no paired name in the config, so its host names it.
    const setup = setUp({ host: 'ct-test-mac' });
    const tree = git(setup.root, 'rev-parse', 'HEAD^{tree}');
    const result = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-checked', '--packaged', '--checked-tree', tree]);
    expect(result.code).toBe(0);
    expect(result.sshLog).toMatch(/devapp-start \d+ [a-f0-9]+ packaged/);
    const line = result.output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '));
    expect(JSON.parse(line!.slice('AIO_DEV_APP_RECEIPT '.length))).toMatchObject({ tree, root: setup.root, mode: 'packaged', computer: 'ct-test-mac' });
    const store = join(setup.fake, 'home/remote-checks/repo.git');
    expect(git(store, 'show', `${tree}:a.ts`)).toBe('committed');
  }, LIMIT);

  it('sends nothing when the actual checked tree does not match', async () => {
    const setup = setUp();
    const result = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-checked', '--checked-tree', 'a'.repeat(40)]);
    expect(result.code).toBe(1);
    expect(result.output).toContain('checked tree');
    expect(result.sshLog).toBe('');
  });
  describe('when the check needs AI tools installed', () => {
    const NEEDS = ['--needs', 'codex,copilot'];
    const argv = async () => ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', ...NEEDS];

    it('starts on a computer that has them, naming what the copy needed in its receipt', async () => {
      const setup = setUp({ host: 'ct-test-mac' });
      setTools(setup, 'ct-test-mac', ['claude', 'codex', 'copilot']);
      const { code, output, sshLog } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(sshLog).toMatch(/^ct-test-mac: .* devapp-providers$/m);
      const line = output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '));
      expect(JSON.parse(line!.slice('AIO_DEV_APP_RECEIPT '.length))).toMatchObject({ computer: 'ct-test-mac', needs: ['codex', 'copilot'] });
    }, LIMIT);

    it('passes a computer that lacks one, though it comes first in the order', async () => {
      const setup = setUp({}, { pc: true });
      setTools(setup, 'far', ['claude', 'codex']);
      setTools(setup, 'pc', ['codex', 'copilot']);
      const { code, output, sshLog } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(output).toContain('Harness is running on the Windows PC');
      expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
    }, LIMIT);

    it('sends nothing and exits 3 naming what each computer lacks when none has them all', async () => {
      const setup = setUp({}, { pc: true });
      setTools(setup, 'far', ['claude']);
      setTools(setup, 'pc', ['codex']);
      const { code, output, sshLog } = await run(setup, await argv());
      expect(code).toBe(3);
      expect(output).toContain('no computer has codex and copilot installed: the test Mac lacks codex and copilot; the Windows PC lacks copilot.');
      expect(output).toContain('Nothing was sent.');
      expect(output).toContain('only checks installation');
      expect(sshLog).not.toMatch(/ (receive|devapp-load|devapp-start|devapp-hold) /);
      expect(existsSync(join(setup.dir, 'dev-apps'))).toBe(false);
      expect(runLog(setup)).toEqual([expect.objectContaining({ kind: 'dev-app', ranOn: 'none', exitCode: 3 })]);
    }, LIMIT);

    it('never falls back to this Mac, even when it is free and the computer that has them is busy', async () => {
      const setup = setUp();
      setTools(setup, 'far', ['codex', 'copilot']);
      setLoad(setup, 'far', LOADED, QUIET);
      const { code, output } = await run(setup, await argv(), { here: QUIET });
      expect(code).toBe(0);
      expect(output).toContain('waiting for a remote computer that can run this copy (the test Mac is busy');
      expect(output).toContain('Harness is running on the test Mac');
    }, LIMIT);

    it('waits for a computer that could not be asked rather than counting it out', async () => {
      const setup = setUp();
      setTools(setup, 'far', 'not a result line', ['codex', 'copilot']);
      const { code, output } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(output).toContain('the test Mac could not be asked what is installed');
      expect(output).toContain('Harness is running on the test Mac');
    }, LIMIT);

    it('treats a failed ask as unknown, not as missing', async () => {
      const setup = setUp();
      setTools(setup, 'far', ['codex', 'copilot']);
      writeFileSync(join(setup.fake, 'ask-fails-far'), '');
      const { code, output } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(output).toContain('the test Mac could not be asked what is installed');
    }, LIMIT);

    it('stops this profile\'s older copy on a computer that lacks them, before starting where they are', async () => {
      const setup = setUp({}, { pc: true });
      setTools(setup, 'far', ['codex', 'copilot']);
      writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB }));
      const { code, sshLog } = await run(setup, await argv());
      expect(code).toBe(0);
      // by the job id the look reported, so a copy that replaced that one since is left alone
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-stop \\d+ ${JOB}$`, 'm'));
      expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(false);
    }, LIMIT);

    it('leaves a copy on a computer that could not be asked running', async () => {
      const setup = setUp({}, { pc: true });
      setTools(setup, 'far', ['codex', 'copilot']);
      setTools(setup, 'pc', 'not a result line');
      writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev' }));
      const { code, sshLog } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(sshLog).not.toMatch(/ devapp-stop /);
      expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(true);
    }, LIMIT);

    it('asks nothing about tools when none are needed', async () => {
      const setup = setUp();
      const { code, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
      expect(code).toBe(0);
      expect(sshLog).not.toContain('devapp-providers');
    }, LIMIT);
  });
  it.each([
    ['scripts/remote-checks/live-test-copy.js', []],
    ['src/main/app/live-test-context.ts', []],
    ['scripts/remote-checks/live-test-copy.js', ['--checked-tree']],
  ])('refuses a checkout without %s before anything is sent (%j)', async (missing, flags) => {
    const setup = setUp();
    git(setup.root, 'rm', '-q', missing);
    git(setup.root, 'commit', '-qm', 'branch cut before the live-test files landed');
    const checked = flags.length ? ['--checked-tree', git(setup.root, 'rev-parse', 'HEAD^{tree}')] : [];
    const result = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-stale', ...checked]);
    expect(result.code).toBe(1);
    expect(result.output).toContain(`no ${missing}`);
    expect(result.output).toContain('merge main');
    expect(result.sshLog).toBe('');
    expect(existsSync(join(setup.fake, 'start-data'))).toBe(false);
  }, LIMIT);

  it('refuses a checkout without the Codex pin helper only when a pin is asked for, before anything is sent', async () => {
    const setup = setUp();
    git(setup.root, 'rm', '-q', 'scripts/remote-checks/codex-pin.js');
    git(setup.root, 'commit', '-qm', 'branch cut before the pin helper landed');
    const refused = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-stale', '--codex-pin', '0.177.4']);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('no scripts/remote-checks/codex-pin.js');
    expect(refused.sshLog).toBe('');
    const plain = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-stale']);
    expect(plain.code).toBe(0);
  }, LIMIT);

  it('refuses a checkout with neither live-test file, naming the first one', async () => {
    const setup = setUp(undefined, { liveTestFiles: false });
    const result = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-stale']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('no scripts/remote-checks/live-test-copy.js');
    expect(result.sshLog).toBe('');
  }, LIMIT);

  it('sends the files on disk, starts the copy there with the data folder as data, and connects the port here', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
    expect(output).toContain('[dev app] building on far');
    expect(code).toBe(0);
    expect(output).toContain(`Harness is running on the test Mac, reached here at http://127.0.0.1:${port}`);
    // The folder name went as data, never inside the command.
    expect(readFileSync(join(setup.fake, 'start-data'), 'utf8')).toBe('/tmp/aio-lt-spec');
    expect(sshLog).not.toContain('aio-lt-spec');
    const started = sshLog.split('\n').find(line => line.includes(' devapp-start '))!;
    expect(started).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 none none none$/);
    const commit = started.split(' ').at(-6)!;
    // The snapshot holds the uncommitted edit, and it reached the far store.
    const store = join(setup.fake, 'home/remote-checks/repo.git');
    expect(git(store, 'show', `${commit}:a.ts`)).toBe('changed, not committed');
    // held to this start's copy by its job id, never by port alone
    expect(sshLog).toMatch(new RegExp(` devapp-hold ${port} ${JOB}$`, 'm'));
    const state = JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8'));
    expect(state).toMatchObject({ host: 'far', port, data: '/tmp/aio-lt-spec', tree: git(store, 'rev-parse', `${commit}^{tree}`) });
    expect(runLog(setup)).toEqual([expect.objectContaining({ kind: 'dev-app', ranOn: 'far', exitCode: 0 })]);
  }, LIMIT);

  it('tries the test Mac before the PC, though the PC comes first in the config', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
    expect(sshLog).not.toMatch(/^pc: .* devapp-start /m);
  }, LIMIT);

  it('starts it on the PC when the test Mac is busy, naming the PC in the receipt', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
    const line = output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!;
    expect(JSON.parse(line.slice('AIO_DEV_APP_RECEIPT '.length))).toMatchObject({ computer: 'windows-pc', mode: 'dev' });
    expect(runLog(setup)).toEqual([expect.objectContaining({ kind: 'dev-app', ranOn: 'pc', exitCode: 0 })]);
  }, LIMIT);

  it('moves on to the PC when the test Mac turns the copy away for having as many as it takes', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'busy-far' });
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
  }, LIMIT);

  it('never sends a signed package to the PC or this Mac: it waits for the test Mac', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED, QUIET);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--packaged']);
    expect(output).toContain('waiting for a remote computer that can run this copy (the test Mac is busy (load 40 on 10 processors))');
    expect(output).not.toContain('Start Harness on this Mac');
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
    expect(sshLog).not.toMatch(/^pc: .* devapp-start /m);
  }, LIMIT);

  it('leaves a busy computer\'s copy in the other mode for devapp-start to refuse, never stopping it', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 1, limit: 3 });
    writeFileSync(join(setup.fake, 'copy-pc'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"packaged"}');
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'taken' });
    expect(code).toBe(1);
    expect(output).toContain('for another data folder, so it was left alone');
    expect(sshLog).toMatch(/^pc: .* devapp-start /m);
    expect(sshLog).not.toMatch(/ devapp-stop /m);
  }, LIMIT);

  it('stops its earlier copy on a now-paused computer, so its tunnel here closes, before starting elsewhere', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'];
    expect((await run(setup, argv)).code).toBe(0);
    // A stand-in for the tunnel: it holds the port here for as long as the far copy lives, as a real one does.
    for (const pid of tunnels) process.kill(pid);
    tunnels.clear();
    const copyFile = join(setup.fake, 'copy-far');
    const holder = spawn(process.execPath, ['-e', `const fs = require('fs');
      require('net').createServer().listen(${port}, '127.0.0.1', () => console.log('held'));
      setInterval(() => { if (!fs.existsSync(${JSON.stringify(copyFile)})) process.exit(0); }, 100);`]);
    await new Promise(resolve => holder.stdout!.once('data', resolve));
    const record = join(setup.dir, 'dev-apps', `${port}.json`);
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), tunnelPid: holder.pid }));
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(config, JSON.stringify(paused));
    writeFileSync(join(setup.root, 'a.ts'), 'changed again\n');
    const { code, output, sshLog } = await run(setup, argv);
    expect(output).toContain("stopping this test's older copy on the test Mac, before starting elsewhere");
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(holder.exitCode).toBe(0);
  }, LIMIT);

  it('leaves alone a copy that replaced its earlier one on a now-paused computer, though both are for the same data folder', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'];
    expect((await run(setup, argv)).code).toBe(0);
    for (const pid of tunnels) process.kill(pid);
    tunnels.clear();
    // This checkout's record still names its earlier copy and a tunnel that is running, but another start has since
    // replaced that copy on the test Mac: the copy there now has another job id.
    const copyFile = join(setup.fake, 'copy-far');
    writeFileSync(copyFile, JSON.stringify({ ...JSON.parse(readFileSync(copyFile, 'utf8')), job: JOB2 }));
    const holder = spawn('sleep', ['300']);
    const record = join(setup.dir, 'dev-apps', `${port}.json`);
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), tunnelPid: holder.pid }));
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(config, JSON.stringify(paused));
    writeFileSync(join(setup.root, 'a.ts'), 'changed again\n');
    try {
      const { code, output, sshLog } = await run(setup, argv);
      expect(sshLog).not.toMatch(/^far: .* devapp-stop /m);
      expect(output).not.toContain("stopping this test's older copy on the test Mac");
      expect(existsSync(copyFile)).toBe(true);
      expect(code).toBe(0);
      expect(output).toContain('Harness is running on the Windows PC');
    } finally {
      holder.kill();
    }
  }, LIMIT);

  it('never signals a process a stale record names', async () => {
    const setup = setUp(null);
    const port = await freePort();
    const other = spawn('sleep', ['300']);
    mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
    writeFileSync(join(setup.dir, 'dev-apps', `${port}.json`), JSON.stringify({ host: 'far', port, root: setup.root, tunnelPid: other.pid }));
    try {
      expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(STAY_HERE);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      other.kill();
    }
  }, LIMIT);

  it('stops a moved copy where it now is, though the record here still names its old computer', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'];
    expect((await run(setup, argv)).code).toBe(0);
    for (const pid of tunnels) process.kill(pid);
    tunnels.clear();
    writeFileSync(join(setup.root, 'a.ts'), 'changed again\n');
    setLoad(setup, 'far', LOADED);
    expect((await run(setup, argv, { scenario: 'lost' })).code).toBe(1);
    expect(JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8'))).toMatchObject({ host: 'far' });
    const { code, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(sshLog.split('\n').filter(line => / devapp-stop /.test(line)).at(-1)).toMatch(/^pc: /);
    expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(false);
  }, LIMIT);

  it('skips the PC for a check that needs a signed-in AI tool', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--mac']);
    expect(code).toBe(STAY_HERE);
    expect(output).toContain('the test Mac is busy (load 40 on 10 processors). Start Harness on this Mac instead');
    expect(sshLog).not.toMatch(/^pc: .* devapp-start /m);
  }, LIMIT);

  it('uses this Mac when the test Mac and the PC are both busy and this Mac is not', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED);
    setLoad(setup, 'pc', { load: 2, cores: 32, copies: 3, limit: 3 });
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(STAY_HERE);
    expect(output).toContain('the Windows PC already runs as many Harness copies as it takes (3)');
    expect(output).toContain('Start Harness on this Mac instead');
    expect(runLog(setup)).toEqual([expect.objectContaining({ kind: 'dev-app', ranOn: 'none', exitCode: STAY_HERE })]);
  }, LIMIT);

  it('keeps looking while every computer is busy, and starts the copy once one is free', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED, QUIET);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 0, limit: 3 });
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { here: LOADED });
    expect(output).toContain('every computer is busy (the test Mac is busy (load 40 on 10 processors); the Windows PC is busy '
      + '(load 60 on 32 processors); this Mac is busy (load 40 on 10 processors))');
    expect(output).toContain('Leave this running');
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
    expect(runLog(setup)).toEqual([expect.objectContaining({ ranOn: 'far', exitCode: 0, waitedMs: 20 })]);
  }, LIMIT);

  it.each(['', '--mac', '--packaged'])('remote-only waits for a suitable remote without reading local load (%s)', async (mode) => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED, QUIET);
    // For Mac-only launches the PC is free but ineligible. For dev launches both remotes are initially busy.
    if (!mode) setLoad(setup, 'pc', { load: 2, cores: 32, copies: 3, limit: 3 });
    const { code, output, sshLog } = await run(setup, [
      'start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--remote-only', ...(mode ? [mode] : []),
    ], { localLoad: () => { throw new Error('remote-only must not inspect this Mac'); } });
    expect(code).toBe(0);
    expect(output).toContain('waiting for a remote computer that can run this copy');
    expect(output).toContain('the test Mac is busy');
    expect(output).not.toContain('Start Harness on this Mac');
    expect(output).toContain('Harness is running on the test Mac');
    expect(sshLog.match(/^far: .* devapp-load /gm)).toHaveLength(2);
    if (mode) expect(sshLog).not.toMatch(/^pc: .* devapp-start /m);
    expect(runLog(setup)).toEqual([expect.objectContaining({ ranOn: 'far', exitCode: 0, waitedMs: 20 })]);
  }, LIMIT);

  it.each(['unreachable', 'paused', 'not-configured'])('remote-only retries when a remote is %s', async (condition) => {
    const setup = setUp(condition === 'not-configured' ? null : { paused: condition === 'paused' });
    const { code, output } = await run(setup, [
      'start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--remote-only',
    ], {
      scenario: condition === 'unreachable' ? 'unreachable' : 'pass',
      localLoad: () => { throw new Error('remote-only must not inspect this Mac'); },
      onWrite: text => {
        if (!text.includes('Looking again')) return;
        // Restore availability only after the scheduler has reported its actual first-pass reason.
        writeFileSync(join(setup.fake, 'scenario'), 'pass');
        writeFileSync(join(setup.dir, 'config.json'), JSON.stringify({
          host: 'far', label: 'the test Mac', platform: 'darwin', ssh: join(setup.fake, 'ssh'),
        }));
      },
    });
    expect(code).toBe(0);
    expect(output).not.toContain('every computer is busy');
    expect(output).toContain(condition === 'unreachable' ? 'the test Mac could not be reached'
      : condition === 'paused' ? 'no unpaused remote computer supports this launch' : 'no test machines are set up');
    expect(runLog(setup)).toEqual([expect.objectContaining({ ranOn: 'far', exitCode: 0, waitedMs: 20 })]);
  }, LIMIT);

  it('joins its copy on a busy computer later in the order when a cut-off start is run again with the same files', async () => {
    const setup = setUp({}, { pc: true });
    const argv = ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'];
    setLoad(setup, 'far', LOADED);
    expect((await run(setup, argv, { scenario: 'lost' })).code).toBe(1);
    setLoad(setup, 'far', QUIET);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 1, limit: 3 });
    const { code, output, sshLog } = await run(setup, argv);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
  }, LIMIT);

  it('moves a changed copy off a busy computer, stopping the old one there, rather than building there', async () => {
    const setup = setUp({}, { pc: true });
    const argv = ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'];
    setLoad(setup, 'far', LOADED);
    expect((await run(setup, argv, { scenario: 'lost' })).code).toBe(1);
    writeFileSync(join(setup.root, 'a.ts'), 'changed again\n');
    setLoad(setup, 'far', QUIET);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 1, limit: 3 });
    const { code, output, sshLog } = await run(setup, argv);
    expect(output).toContain("stopping this test's older copy on the Windows PC, which is busy");
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-stop \\d+ ${JOB}$`, 'm'));
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
  }, LIMIT);

  it('leaves a busy computer\'s older copy running when its look gave no job id, never stopping it by port alone', async () => {
    const setup = setUp({}, { pc: true });
    const argv = ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'];
    setLoad(setup, 'far', LOADED);
    expect((await run(setup, argv, { scenario: 'lost' })).code).toBe(1);
    // as the far side reports a copy replaced while it was looked at
    const copyFile = join(setup.fake, 'copy-pc');
    const copy = JSON.parse(readFileSync(copyFile, 'utf8'));
    delete copy.job;
    writeFileSync(copyFile, JSON.stringify(copy));
    writeFileSync(join(setup.root, 'a.ts'), 'changed again\n');
    setLoad(setup, 'far', QUIET);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 1, limit: 3 });
    const { code, output, sshLog } = await run(setup, argv);
    expect(output).toContain('it sent no job id, so it was left running');
    expect(sshLog).not.toMatch(/ devapp-stop /);
    expect(existsSync(copyFile)).toBe(true);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
  }, LIMIT);

  it('reads the config again each time round, so a computer paused during the wait is passed by', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED, QUIET);
    setLoad(setup, 'pc', { load: 60, cores: 32, copies: 0, limit: 3 }, QUIET);
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(join(setup.dir, 'paused.json'), JSON.stringify(paused));
    // Both are busy at the first look and quiet at the second; the test Mac is paused in between.
    writeFileSync(join(setup.fake, 'after-look-pc'), `cp '${join(setup.dir, 'paused.json')}' '${config}'\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { here: LOADED });
    expect(output).toContain('every computer is busy');
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(sshLog.match(/^far: .* devapp-load /gm)).toHaveLength(1);
  }, LIMIT);

  it('says to start it here when the test Mac is out of reach', async () => {
    // With "Use this Mac when the others are busy or away" off, as on James's Mac: live-test copies may still come here.
    const setup = setUp();
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'unreachable' });
    expect(code).toBe(STAY_HERE);
    expect(output).toContain('the test Mac could not be reached. Start Harness on this Mac instead');
  }, LIMIT);

  it('passes a paused test Mac by without asking anything of it', async () => {
    const setup = setUp({ paused: true });
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(STAY_HERE);
    expect(output).toContain('Start Harness on this Mac instead');
    expect(sshLog).toBe('');
  });

  it('starts it here when no test machines are set up', async () => {
    const setup = setUp(null);
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(STAY_HERE);
    expect(output).toContain('no test machines are set up');
  });

  it('fails, saying why, when the copy does not build', async () => {
    const setup = setUp();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'failed' });
    expect(code).toBe(1);
    expect(output).toContain('Harness did not start on the test Mac: npm run build:main failed');
    expect(sshLog).toMatch(new RegExp(` devapp-stop \\d+ ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(/ devapp-stop \d+$/m);
  }, LIMIT);

  it('reports cleanup that could not be confirmed after a failed build', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'], { scenario: 'failed-cleanup' });
    expect(code).toBe(1);
    expect(output).toContain(`the failed copy: its stop could not be confirmed; run stop --port ${port} and check status`);
  }, LIMIT);

  it('leaves alone the newer copy that replaced this start\'s copy on the port while it built', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'], { scenario: 'replaced' });
    expect(code).toBe(1);
    expect(output).toContain('another start replaced this copy while it started');
    // by its own job id only, which the far side finds is no longer the port's; by port alone the newer copy would go
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(output).toContain(`the failed copy: left the copy on port ${port} alone: it is not the one this stop was for`);
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(true);
  }, LIMIT);

  it('stops nothing when the far side failed before it made a copy', async () => {
    const setup = setUp();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'failed-early' });
    expect(code).toBe(1);
    expect(output).toContain('Harness did not start on the test Mac: the snapshot was not received');
    expect(sshLog).not.toContain(' devapp-stop ');
  }, LIMIT);

  it('stops only its own copy when the port here was taken while the copy started', async () => {
    const setup = setUp();
    const port = await freePort();
    const holder = createServer();
    try {
      const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'], {
        onWrite: (text) => { if (text.startsWith('AIO_DEV_APP_START ')) holder.listen(port, '127.0.0.1'); },
      });
      expect(code).toBe(1);
      expect(output).toContain(`port ${port} is in use on this Mac, perhaps by a copy started here`);
      expect(output).toContain(`the copy on the test Mac: stopped the Harness copy on port ${port}`);
      expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
      expect(sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    } finally {
      await new Promise(resolve => holder.close(resolve));
    }
  }, LIMIT);

  const startArgs = (port: number) => ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'];
  const holdPids = (setup: Setup) => readFileSync(join(setup.fake, 'hold-pids'), 'utf8').trim().split('\n').map(Number);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  // A stopped tunnel can take a moment to end and be reaped on a busy computer, and until then it still answers as alive.
  const ends = async (pid: number) => {
    const deadline = Date.now() + 5_000;
    while (alive(pid)) {
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return true;
  };
  const holds = (sshLog: string) => sshLog.split('\n').filter(line => line.includes(' devapp-hold ')).length;

  it('tries the connection back to the copy three times, then stops the far copy and says why each try failed', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, startArgs(port), { scenario: 'no-tunnel' });
    expect(code).toBe(1);
    expect(output).toContain('the connection to it from here did not work');
    expect(output).toContain('trying again (2 of 3)');
    expect(output).toContain('trying again (3 of 3)');
    for (const attempt of [1, 2, 3]) expect(output).toContain(`attempt ${attempt}: the connection to the far end ended before it was ready`);
    // The far computer was asked whether the copy answers there, so the failure says which side is at fault.
    expect(sshLog).toContain(` devapp-probe ${port}`);
    expect(output).toContain('the copy does answer on the test Mac itself, so it is the connection from this Mac that fails');
    expect(holds(sshLog)).toBe(3);
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
    // The reasons stay in the copy's tunnel log, for whoever looks afterwards.
    const log = readFileSync(join(setup.dir, 'dev-apps', `${port}.${JOB}.tunnel.log`), 'utf8');
    expect(log).toContain('attempt 3:');
    expect(log).toContain('the copy does answer on the test Mac itself');
    expect(runLog(setup).at(-1)).toMatchObject({ exitCode: 1, fellBackBecause: 'the tunnel did not open' });
  }, LIMIT);

  it('says the copy itself is silent when the far computer cannot reach its debugging port either', async () => {
    const setup = setUp();
    writeFileSync(join(setup.fake, 'probe-silent'), '');
    const { code, output } = await run(setup, startArgs(await freePort()), { scenario: 'no-tunnel' });
    expect(code).toBe(1);
    expect(output).toContain('the copy does not answer on the test Mac either (nothing answers on its debugging port there)');
  }, LIMIT);

  it('says so when the far computer cannot be asked about the copy', async () => {
    const setup = setUp();
    const { output } = await run(setup, startArgs(await freePort()), { scenario: 'no-tunnel-probe-lost' });
    expect(output).toContain('the test Mac could not be asked whether the copy answers there');
  }, LIMIT);

  it('gives a slow tunnel up and tries again, and the copy is kept when the second connection answers', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, startArgs(port), {
      scenario: 'slow-tunnel', env: { AIO_DEVAPP_TUNNEL_WAIT_MS: '1500' },
    });
    expect(code).toBe(0);
    expect(output).toContain('the far end did not say it was ready within 2 seconds');
    expect(output).toContain('trying again (2 of 3)');
    expect(output).toContain('Harness is running on the test Mac');
    expect(holds(sshLog)).toBe(2);
    expect(sshLog).not.toContain(' devapp-stop ');
    expect(sshLog).not.toContain(' devapp-probe ');
    // The slow tunnel was stopped, so it cannot connect later and hold the port; the record names the one that worked.
    const [slow, worked] = holdPids(setup);
    const { tunnelPid } = JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')) as { tunnelPid: number };
    expect(tunnelPid).toBe(worked);
    expect(await ends(slow)).toBe(true);
    expect(alive(worked)).toBe(true);
    process.kill(worked);
  }, LIMIT);

  it('stops a tunnel that nothing answers behind and tries again, keeping the copy when the next one answers', async () => {
    const setup = setUp();
    const port = await freePort();
    const seen: number[] = [];
    const { code, output, sshLog } = await run(setup, startArgs(port), {
      answers: async (asked) => { seen.push(asked); return seen.length > 1; },
    });
    expect(code).toBe(0);
    expect(output).toContain('attempt 1: the connection opened but nothing answered behind it');
    expect(output).toContain('trying again (2 of 3)');
    expect(holds(sshLog)).toBe(2);
    expect(sshLog).not.toContain(' devapp-stop ');
    const [first, second] = holdPids(setup);
    expect(await ends(first)).toBe(true);
    process.kill(second);
  }, LIMIT);

  it('stops the far copy when nothing ever answers through the tunnel, and leaves no tunnel running', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, startArgs(port), { answers: false });
    expect(code).toBe(1);
    for (const attempt of [1, 2, 3]) expect(output).toContain(`attempt ${attempt}: the connection opened but nothing answered behind it`);
    expect(holds(sshLog)).toBe(3);
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(await Promise.all(holdPids(setup).map(ends))).toEqual([true, true, true]);
  }, LIMIT);

  it('joins its own running copy, reusing the connection already here', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    const again = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
    expect(again.code).toBe(0);
    // Same files and an answering port: the second start opened no second tunnel.
    expect(again.sshLog.split('\n').filter(line => line.includes(' devapp-hold ')).length).toBe(1);
  }, LIMIT);

  it('does not reuse the connection here for a copy that replaced the one it was opened for, though everything else matches', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, startArgs(port))).code).toBe(0);
    const [first] = holdPids(setup);
    const again = await run(setup, startArgs(port), { scenario: 'new-job' });
    expect(again.code).toBe(0);
    // The answering port is the old tunnel's, so only the job id tells them apart: a second tunnel, held for the new copy.
    expect(holds(again.sshLog)).toBe(2);
    expect(again.sshLog).toMatch(new RegExp(` devapp-hold ${port} ${JOB2}$`, 'm'));
    const record = JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')) as { job: string; tunnelPid: number };
    expect(record.job).toBe(JOB2);
    expect(record.tunnelPid).not.toBe(first);
    process.kill(first);
  }, LIMIT);

  it('leaves a newer start\'s record alone when that copy took the port while this start rejoined its own', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, startArgs(port))).code).toBe(0);
    const [first] = holdPids(setup);
    // The rejoin's own check still finds its copy's browser, and as it does a newer start saves its record; by the
    // receipt the newer copy answers on the port.
    let asked = 0;
    const again = await run(setup, startArgs(port), {
      answers: async () => {
        if (asked++ > 0) return OTHER_BROWSER;
        mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
        writeFileSync(join(setup.dir, 'dev-apps', `${port}.json`), `${JSON.stringify({ port, data: '/tmp/aio-lt-spec', root: setup.root, job: JOB2, browser: OTHER_BROWSER })}\n`);
        return BROWSER;
      },
    });
    expect(again.code).toBe(1);
    expect(holds(again.sshLog)).toBe(1);
    expect(again.output).toContain(`port ${port} here no longer answers for the copy on the test Mac that this start launched, so there is no receipt`);
    expect(again.output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(again.sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect((JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')) as { job: string }).job).toBe(JOB2);
    process.kill(first);
  }, LIMIT);

  it('does not reuse the connection here once the port answers for another browser than the one it was held for', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, startArgs(port))).code).toBe(0);
    const [first] = holdPids(setup);
    let asked = 0;
    // The same copy by every record, but another browser answers on the port here: a second tunnel, which answers for the copy's.
    const again = await run(setup, startArgs(port), { answers: async () => (asked++ === 0 ? OTHER_BROWSER : BROWSER) });
    expect(again.code).toBe(0);
    expect(holds(again.sshLog)).toBe(2);
    const record = JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')) as { browser: string; tunnelPid: number };
    expect(record.browser).toBe(BROWSER);
    expect(record.tunnelPid).not.toBe(first);
    process.kill(first);
  }, LIMIT);

  it('says to run it again when the connection drops while Harness starts', async () => {
    const setup = setUp();
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'lost' });
    expect(code).toBe(1);
    expect(output).toContain('Run the same command again: it joins the copy if it is still starting');
  }, LIMIT);

  it('leaves another live test\'s copy on the same port alone', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'], { scenario: 'taken' });
    expect(code).toBe(1);
    expect(output).toContain('another live test already has a Harness copy on that debugging port, for another data folder');
    expect(sshLog).not.toContain('devapp-stop');
    expect(sshLog).not.toContain('devapp-hold');
  }, LIMIT);

  it('sends nothing when the port is already in use here by something else', async () => {
    const setup = setUp();
    const holder = createServer();
    const port = await new Promise<number>(resolve => holder.listen(0, '127.0.0.1', () => resolve((holder.address() as { port: number }).port)));
    try {
      const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
      expect(code).toBe(1);
      expect(output).toContain(`port ${port} is in use on this Mac`);
      expect(sshLog).toBe('');
    } finally {
      await new Promise(resolve => holder.close(resolve));
    }
  });

  it('refuses a folder outside Harness', async () => {
    const setup = setUp();
    const other = join(setup.base, 'other');
    mkdirSync(other);
    git(other, 'init', '-q');
    const { code, output } = await run(setup, ['start', '--port', '9444', '--data', '/tmp/aio-lt-spec'], { cwd: other });
    expect(code).toBe(2);
    expect(output).toContain('run it from inside a Harness checkout');
  });
});

describe('dev-app stop and shell without a record here', () => {
  it('asks each computer which has the copy, and stops it there by its job id', async () => {
    const setup = setUp({}, { pc: true });
    const copy = JSON.stringify({ tree: 'x', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB });
    writeFileSync(join(setup.fake, 'copy-pc'), copy);
    const port = await freePort();
    const { code, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(/^far: .* devapp-stop /m);
    writeFileSync(join(setup.fake, 'copy-pc'), copy);
    expect((await run(setup, ['shell', '--port', String(port), 'true'])).sshLog).toMatch(/^pc: .* devapp-shell /m);
  }, LIMIT);

  it('stops nothing by port alone: a copy its computer gave no steady job id for is left, with the record here', async () => {
    const setup = setUp({}, { pc: true });
    // As the far script answers when the copy on the port was replaced while it looked.
    writeFileSync(join(setup.fake, 'copy-pc'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev","job":""}');
    const port = await freePort();
    const record = join(setup.dir, 'dev-apps', `${port}.json`);
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, JSON.stringify({ port, host: 'pc', data: '/tmp/aio-lt-spec', mode: 'dev' }));
    const { code, output, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(1);
    expect(output).toContain('gave no steady job id for what is on port');
    expect(sshLog).not.toContain(' devapp-stop ');
    expect(existsSync(record)).toBe(true);
    expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(true);
  }, LIMIT);

  it('says there was nothing to stop when every computer answers without the copy', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output } = await run(setup, ['stop', '--port', String(await freePort())]);
    expect(code).toBe(0);
    expect(output).toContain('so there was nothing to stop');
  }, LIMIT);

  it('fails, naming it, when a computer that might have the copy cannot be reached', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output } = await run(setup, ['stop', '--port', String(await freePort())], { scenario: 'unreachable-pc' });
    expect(code).toBe(1);
    expect(output).toContain('the Windows PC could not be reached to look for the copy');
    expect(output).not.toContain('nothing to stop');
  }, LIMIT);
});

describe('dev-app stop', () => {
  const record = (setup: Setup, port: number) => join(setup.dir, 'dev-apps', `${port}.json`);
  const tunnelLog = (setup: Setup, port: number, holder: string) => join(setup.dir, 'dev-apps', `${port}.${holder}.tunnel.log`);
  /** What a newer start on the same port saves here: its own copy's record, and its tunnel's log. */
  const newerStart = (setup: Setup, port: number) => `printf '%s' '${JSON.stringify({ host: 'far', port, data: '/tmp/aio-lt-newer', job: JOB2 })}' > '${record(setup, port)}'
printf 'held\n' > '${tunnelLog(setup, port, JOB2)}'\n`;

  it('stops the copy on the machine it started on, by its job id, and forgets its record and its own tunnel log here', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    // another holder's log for the same port is not this copy's, so it stays, as does another port's
    writeFileSync(tunnelLog(setup, port, JOB2), 'attempt 1: refused\n');
    writeFileSync(tunnelLog(setup, port + 1, JOB2), 'attempt 1: refused\n');
    expect(existsSync(tunnelLog(setup, port, JOB))).toBe(true);
    const { code, output, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(output).toContain(`stopped the Harness copy on port ${port}`);
    expect(output).not.toContain('AIO_REMOTE_RESULT');
    expect(existsSync(record(setup, port))).toBe(false);
    expect(readdirSync(join(setup.dir, 'dev-apps')).filter(name => name.endsWith('.tunnel.log')).sort())
      .toEqual([`${port + 1}.${JOB2}.tunnel.log`, `${port}.${JOB2}.tunnel.log`].sort());
  }, LIMIT);

  it('keeps the record and tunnel log a newer start saves here while the stop is on the far computer', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    writeFileSync(join(setup.fake, 'during-stop'), newerStart(setup, port));
    const { code, output, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(code).toBe(1);
    expect(output).toContain('another start has saved a record for port');
    expect(JSON.parse(readFileSync(record(setup, port), 'utf8'))).toMatchObject({ job: JOB2, data: '/tmp/aio-lt-newer' });
    expect(readFileSync(tunnelLog(setup, port, JOB2), 'utf8')).toBe('held\n');
  }, LIMIT);

  it('fails, keeping a newer copy\'s record, when the far computer says a newer copy replaced the one it was for', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    writeFileSync(join(setup.fake, 'stop-left'), '');
    writeFileSync(join(setup.fake, 'during-stop'), newerStart(setup, port));
    const { code, output } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(1);
    expect(output).toContain(`left the copy on port ${port} alone`);
    expect(output).toContain('a newer copy has replaced the one this stop was for');
    expect(JSON.parse(readFileSync(record(setup, port), 'utf8'))).toMatchObject({ job: JOB2 });
    expect(existsSync(tunnelLog(setup, port, JOB2))).toBe(true);
  }, LIMIT);

  it('forgets the replaced copy\'s own record when the far computer left a newer copy alone', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    writeFileSync(join(setup.fake, 'stop-left'), '');
    const { code } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(1);
    expect(existsSync(record(setup, port))).toBe(false);
    expect(existsSync(tunnelLog(setup, port, JOB))).toBe(false);
  }, LIMIT);

  it('keeps a record saved here while it looked for a copy, when no computer has one', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const stale = { host: 'far', port, data: '/tmp/aio-lt-spec', job: JOB };
    mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
    writeFileSync(record(setup, port), JSON.stringify(stale));
    // unchanged, the stale record goes
    let { code, output } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(output).toContain('so there was nothing to stop');
    expect(existsSync(record(setup, port))).toBe(false);
    writeFileSync(record(setup, port), JSON.stringify(stale));
    writeFileSync(join(setup.fake, 'after-look-far'), newerStart(setup, port));
    ({ code, output } = await run(setup, ['stop', '--port', String(port)]));
    expect(code).toBe(1);
    expect(output).toContain('another start has saved a record for port');
    expect(JSON.parse(readFileSync(record(setup, port), 'utf8'))).toMatchObject({ job: JOB2 });
    expect(existsSync(tunnelLog(setup, port, JOB2))).toBe(true);
  }, LIMIT);

  it('forgets the copy\'s record when the far computer has nothing of its job left, as when it stopped it', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    writeFileSync(join(setup.fake, 'stop-none'), '');
    const { code, output } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(output).toContain(`no copy of that job is left on port ${port}`);
    expect(existsSync(record(setup, port))).toBe(false);
    expect(existsSync(tunnelLog(setup, port, JOB))).toBe(false);
  }, LIMIT);

  it('removes a port\'s record or tunnel log in one place only, the helper that checks whose it is', () => {
    const source = readFileSync(require.resolve('./dev-app.js'), 'utf8');
    const start = source.indexOf('async function forgetRecord(');
    const end = source.indexOf('\n}\n', start);
    expect(start).toBeGreaterThan(-1);
    const helper = source.slice(start, end);
    const outside = source.slice(0, start) + source.slice(end);
    const removals = (text: string) => text.match(/\b(?:rmSync|unlinkSync|rmdirSync|rm|unlink|rmdir|truncateSync|truncate|renameSync|rename)\s*\([^;]*/g) ?? [];
    // Every other removal is of something that is no port record or tunnel log, named here, so a removal through a
    // variable holding one cannot slip by.
    expect(removals(outside).filter(call => !/^rmSync\((?:folder|workerRecordFile\(env, port\)), /.test(call))).toEqual([]);
    // A worker's record goes only through replaceWorkerRecord, which checks it is still the worker the stop was for.
    const workerHelper = source.slice(source.indexOf('async function replaceWorkerRecord('), source.indexOf('\n}\n', source.indexOf('async function replaceWorkerRecord(')));
    expect(removals(source).filter(call => /workerRecordFile/.test(call))).toEqual(removals(workerHelper).filter(call => /workerRecordFile/.test(call)));
    expect(removals(workerHelper).filter(call => /workerRecordFile/.test(call))).toHaveLength(1);
    expect(removals(helper).filter(call => /stateFile/.test(call))).toHaveLength(1);
    expect(source).not.toMatch(/removeTunnelLogs/);
  });
});

describe('dev-app extend', () => {
  it('asks the computer that has the copy to keep that one port\'s copy, and says what it answered', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-far'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev"}');
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['extend', '--port', String(port), '--hours', '9']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-extend ${port} 9$`, 'm'));
    expect(sshLog).not.toMatch(/^pc: .* devapp-extend /m);
    expect(output).toContain(`the copy on port ${port} stops by itself at`);
    expect(output).not.toContain('AIO_REMOTE_RESULT');
  }, LIMIT);

  it('fails with the far script\'s reason when the copy is refused, and when no computer has the copy', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-far'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev"}');
    writeFileSync(join(setup.fake, 'extend-result'), 'AIO_REMOTE_RESULT {"status":"refused","reason":"a copy can run for 7 days at most after it started"}\n');
    const port = await freePort();
    const refused = await run(setup, ['extend', '--port', String(port), '--hours', '9']);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('was not extended: a copy can run for 7 days at most after it started');
    rmSync(join(setup.fake, 'copy-far'));
    const nowhere = await run(setup, ['extend', '--port', String(port), '--hours', '9']);
    expect(nowhere.code).toBe(1);
    expect(nowhere.output).toContain(`no computer has a Harness copy on port ${port}`);
    // Only the refused ask above went to a computer.
    expect(nowhere.sshLog.match(/devapp-extend/g)).toHaveLength(1);
  }, LIMIT);

  it('fails, and says there was no answer, when the far script prints no result', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-far'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev"}');
    const port = await freePort();
    writeFileSync(join(setup.fake, 'extend-result'), '');
    const { code, output } = await run(setup, ['extend', '--port', String(port), '--hours', '9']);
    expect(code).toBe(1);
    expect(output).toContain('was not extended: no answer from the far script');
  }, LIMIT);
});

describe('dev-app reopen', () => {
  it('asks the computer that has the copy, and fails with its reason when refused', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-far'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"packaged"}');
    const port = await freePort();
    const armed = await run(setup, ['reopen', '--port', String(port)]);
    expect(armed.code).toBe(0);
    expect(armed.sshLog).toMatch(new RegExp(`^far: .* devapp-reopen ${port}$`, 'm'));
    expect(armed.output).toContain(`the copy on port ${port} opens Harness again the next time it quits`);
    expect(armed.output).not.toContain('AIO_REMOTE_RESULT');
    writeFileSync(join(setup.fake, 'reopen-result'), 'AIO_REMOTE_RESULT {"status":"refused","reason":"only a copy on a Mac can be opened again"}\n');
    const refused = await run(setup, ['reopen', '--port', String(port)]);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('will not open Harness again: only a copy on a Mac can be opened again');
  }, LIMIT);
});

describe('dev-app Windows worker', () => {
  const TOKEN = 'placeholder-pairing-token';
  const WORKER_ID = '11111111-2222-4333-8444-555555555555';
  /** The copy's answer once it lists the stand-in worker's Claude sign-in. */
  const STAND_IN_SIGNED_IN = { signIn: { provider: 'claude', profileId: 'legacy', state: 'signed-in', identity: 'stand-in@example.invalid' } };
  const worker = (setup: Setup, port: number, scenario = 'pass') => run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791'], {
    workerScenario: scenario, secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
  });
  /** The checkout the dev-app.js under test lives in: never where a worker's program, stand-in or extension may come from. */
  const SCRIPT_CHECKOUT = realpathSync(join(__dirname, '..', '..'));
  /** The test checkout's own stand-in Claude and browser extension, different from those beside this script. */
  const SPEC_STAND_IN = '#!/usr/bin/env node\n// the stand-in Claude of the test checkout\n';
  function addWorkerFiles(root: string) {
    mkdirSync(join(root, 'scripts', 'remote-checks'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'remote-checks', 'claude-limit-stand-in.js'), SPEC_STAND_IN);
    const extension = join(root, 'resources', 'browser-extension');
    mkdirSync(extension, { recursive: true });
    writeFileSync(join(extension, 'manifest.json'), '{"name":"test checkout extension","manifest_version":3}\n');
    writeFileSync(join(extension, 'background.js'), '// the background of the test checkout\n');
  }
  /** A copy started on the PC, as a Windows check would. */
  async function copyOnPc() {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--pc'])).code).toBe(0);
    addWorkerFiles(setup.root);
    return { setup, port };
  }

  it('takes a coordinator port that is not the installed Harness\'s, and options only where they belong', () => {
    expect(parse(['worker-start', '--port', '9444', '--coordinator-port', '49791']).options).toMatchObject({ coordinatorPort: 49791 });
    expect(() => parse(['worker-start', '--port', '9444'])).toThrow(/needs --coordinator-port/);
    expect(() => parse(['worker-start', '--port', '9444', '--coordinator-port', '4878'])).toThrow(/installed Harness's own/);
    expect(() => parse(['worker-start', '--port', '9444', '--coordinator-port', '80'])).toThrow(/1024 to 65535/);
    expect(() => parse(['worker-stop', '--port', '9444', '--coordinator-port', '49791'])).toThrow(/doesn't take/);
    expect(() => parse(['stop', '--port', '9444', '--pc'])).toThrow(/doesn't take --pc/);
    expect(parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-owned', '--pc']).options.pcOnly).toBe(true);
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-owned', '--pc', '--mac'])).toThrow(/cannot be used together/);
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-owned', '--pc', '--packaged'])).toThrow(/needs a Mac/);
  });

  it('starts a copy only on the PC with --pc, though the test Mac is free and first in the order', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--pc']);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(sshLog).toMatch(/^pc: .* devapp-start /m);
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
  }, LIMIT);

  it('waits for the PC rather than using this Mac or the test Mac when the PC is busy', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'pc', LOADED, QUIET);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--pc'], {
      localLoad: () => { throw new Error('--pc must not inspect this Mac'); },
    });
    expect(code).toBe(0);
    expect(output).toContain('waiting for a remote computer that can run this copy');
    expect(sshLog).not.toMatch(/^far: .* devapp-start /m);
  }, LIMIT);

  it('starts a worker for the copy, sending the token on stdin only, and reports a receipt', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(readFileSync(join(setup.fake, 'worker-token'), 'utf8')).toBe(`${TOKEN}\n`);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32}$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    expect(output).not.toContain(TOKEN);
    const receipt = /^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)?.[1];
    expect(JSON.parse(receipt!)).toMatchObject({ computer: 'windows-pc', port, joined: false, nodeId: WORKER_ID, name: 'lt-disposable-windows-worker' });
    expect(output).toContain('C:\\Temp\\aio-lt-winworker-9\\work');
  }, LIMIT);

  it('takes the worker-local Codex sign-in account only as one plain email address, and only for worker-start', () => {
    const base = ['worker-start', '--port', '9444', '--coordinator-port', '49791'];
    expect(parse(base).options.codexLoginIdentity).toBeNull();
    expect(parse([...base, '--codex-login-identity', 'someone@example.org']).options).toMatchObject({ codexLoginIdentity: 'someone@example.org' });
    for (const bad of ['', 'no-at-sign', 'a b@example.org', 'a@example.org;id', 'a@example.org$(id)', '`id`@example.org', "a'@example.org", 'a@b', '@example.org', `${'x'.repeat(65)}@example.org`]) {
      expect(() => parse([...base, '--codex-login-identity', bad]), bad).toThrow(/plain email address/);
    }
    expect(() => parse([...base, '--codex-login-identity'])).toThrow(/plain email address/);
    expect(() => parse(['worker-stop', '--port', '9444', '--codex-login-identity', 'someone@example.org'])).toThrow(/doesn't take/);
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-x', '--codex-login-identity', 'someone@example.org'])).toThrow(/doesn't take/);
  });

  it('hands the Codex sign-in account to the far script as an argument, never the token, and records that a policy was set', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--codex-login-identity', 'someone@example.org'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} someone@example.org$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ nodeId: WORKER_ID, codexLoginPolicy: true });
  }, LIMIT);

  it('records no sign-in policy when no account was asked for', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32}$`, 'm'));
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ codexLoginPolicy: false });
  }, LIMIT);

  it('takes --remote-checks only for worker-start', () => {
    const base = ['worker-start', '--port', '9444', '--coordinator-port', '49791'];
    expect(parse(base).options.remoteChecks).toBe(false);
    expect(parse([...base, '--remote-checks']).options.remoteChecks).toBe(true);
    for (const action of ['worker-stop', 'worker-hold', 'worker-resume', 'status']) {
      expect(() => parse([action, '--port', '9444', '--remote-checks']), action).toThrow(/doesn't take/);
    }
    expect(() => parse(['start', '--port', '9444', '--data', '/tmp/aio-lt-x', '--remote-checks'])).toThrow(/doesn't take/);
  });

  it('asks the far script for remote checks as its last argument, keeping the other arguments in their places, and reports it in the receipt', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--remote-checks'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - - - linux-space$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ nodeId: WORKER_ID, remoteChecks: true });
    // Without the flag the receipt says there are none, and the argument list is as it was.
    const plain = await worker(setup, port);
    expect(plain.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32}$`, 'm'));
    const receipts = [...plain.output.matchAll(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/gm)];
    expect(JSON.parse(receipts.at(-1)![1]!)).toMatchObject({ remoteChecks: false });
  }, LIMIT);

  it('takes a stand-in Claude only for worker-start, with a work time from 1 to 3600 seconds only alongside it', () => {
    const base = ['worker-start', '--port', '9444', '--coordinator-port', '49791'];
    expect(parse(base).options).toMatchObject({ claudeStandIn: false, standInSeconds: null });
    expect(parse([...base, '--claude-stand-in']).options).toMatchObject({ claudeStandIn: true, standInSeconds: null });
    expect(parse([...base, '--claude-stand-in', '--stand-in-seconds', '45']).options).toMatchObject({ claudeStandIn: true, standInSeconds: 45 });
    for (const bad of ['0', '3601', '-1', '1.5', 'soon', '', '007']) {
      expect(() => parse([...base, '--claude-stand-in', '--stand-in-seconds', bad]), bad).toThrow(/whole number from 1 to 3600/);
    }
    expect(() => parse([...base, '--stand-in-seconds', '45'])).toThrow(/goes with --claude-stand-in/);
    expect(() => parse(['worker-stop', '--port', '9444', '--claude-stand-in'])).toThrow(/doesn't take/);
    expect(() => parse(['worker-hold', '--port', '9444', '--claude-stand-in'])).toThrow(/doesn't take/);
    expect(() => parse(['worker-resume', '--port', '9444', '--coordinator-port', '49791'])).toThrow(/doesn't take/);
    expect(parse(['worker-hold', '--port', '9444']).action).toBe('worker-hold');
    expect(parse(['worker-resume', '--port', '9444']).action).toBe('worker-resume');
  });

  it('sends the stand-in Claude and the worker program built from the checkout it is run in as the second and third stdin lines, and the work time as an argument', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const builtFrom: string[] = [];
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in', '--stand-in-seconds', '45'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
      checkoutState: null, buildBundle: (_write, root) => { builtFrom.push(root); return gzipSync(WORKER_PROGRAM); },
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - - 45$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    const [token, standIn, bundle, ...rest] = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
    expect(token).toBe(TOKEN);
    expect(rest).toEqual(['']);
    // The worker program of this checkout, gzipped, is the third line: the installed one on the PC may predate the isolation.
    expect(gunzipSync(Buffer.from(bundle!, 'base64')).equals(WORKER_PROGRAM)).toBe(true);
    // Both come from the checkout it is run in, never from the one this script is in, and the receipt names that checkout's commit.
    expect(Buffer.from(standIn!, 'base64').toString('utf8')).toBe(SPEC_STAND_IN);
    expect(builtFrom).toEqual([setup.root]);
    expect(setup.root).not.toBe(SCRIPT_CHECKOUT);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: setup.root, encoding: 'utf8' }).trim();
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({
      nodeId: WORKER_ID, claudeStandIn: true, standInSeconds: 45,
      checkoutProgram: { commit: head, uncommittedChanges: true, bundleSha256: createHash('sha256').update(gzipSync(WORKER_PROGRAM)).digest('hex') },
    });
  }, LIMIT);

  it('refuses a stand-in or a test browser outside a Harness checkout, and a checkout with no stand-in, before anything is built or sent', async () => {
    for (const option of ['--claude-stand-in', '--test-browser']) {
      const { setup, port } = await copyOnPc();
      const outside = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', option], {
        cwd: setup.base, secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
        buildBundle: () => { throw new Error('nothing is built outside a checkout'); },
        packExtension: () => { throw new Error('nothing is packed outside a checkout'); },
      });
      expect(outside.code, option).not.toBe(0);
      expect(outside.output, option).toContain('from inside a Harness checkout');
      expect(outside.sshLog, option).not.toContain('devapp-worker-start');
    }
    const { setup, port } = await copyOnPc();
    rmSync(join(setup.root, 'scripts', 'remote-checks', 'claude-limit-stand-in.js'));
    const missing = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'], {
      secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]), buildBundle: () => { throw new Error('nothing is built without the stand-in'); },
    });
    expect(missing.code).toBe(1);
    expect(missing.output).toContain(`the stand-in Claude of the checkout at ${setup.root} could not be read`);
    expect(missing.sshLog).not.toContain('devapp-worker-start');
  }, LIMIT);

  describe('--test-browser', () => {
    const BROWSER_LIVE = { node: { status: 'connected', platform: 'win32', testBrowser: { state: 'running', sharedTab: 'shared', extensionVersion: '0.2.70' } } };
    const startWithBrowser = async (workerScenario = 'pass', extra: string[] = [], live: unknown = BROWSER_LIVE) => {
      const { setup, port } = await copyOnPc();
      const expressions = await fakeCopy(port, { live });
      const ran = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--test-browser', ...extra], {
        workerScenario, secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
      });
      return { setup, port, expressions, ...ran };
    };

    it('builds this checkout\'s worker program, sends it as the line after the token, and asks for a test browser by the last argument', async () => {
      const { code, output, sshLog, setup, port } = await startWithBrowser();
      expect(code).toBe(0);
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - - - - - test-browser$`, 'm'));
      expect(sshLog).not.toContain(TOKEN);
      const [token, bundle, extension, ...rest] = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
      expect(token).toBe(TOKEN);
      expect(rest).toEqual(['']);
      expect(gunzipSync(Buffer.from(bundle!, 'base64')).equals(WORKER_PROGRAM)).toBe(true);
      expect(output).not.toContain('signed in to Claude');
      // The line after the program is the browser extension folder of the checkout it is run in (not the one beside this script),
      // packed: every file, byte for byte, and nothing else.
      const unpacked = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-extension-')));
      temps.push(unpacked);
      writeFileSync(join(unpacked, 'sent.tgz'), Buffer.from(extension!, 'base64'));
      mkdirSync(join(unpacked, 'out'));
      execFileSync('tar', ['-xzf', join(unpacked, 'sent.tgz'), '-C', join(unpacked, 'out')]);
      const checkout = join(setup.root, 'resources', 'browser-extension');
      const files = readdirSync(checkout).filter(name => !name.startsWith('.')).sort();
      expect(files).toEqual(['background.js', 'manifest.json']);
      expect(setup.root).not.toBe(SCRIPT_CHECKOUT);
      expect(readdirSync(join(unpacked, 'out')).sort()).toEqual(files);
      for (const name of files) expect(readFileSync(join(unpacked, 'out', name)).equals(readFileSync(join(checkout, name))), name).toBe(true);
      expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!).testBrowser.extensionSha256)
        .toBe(createHash('sha256').update(Buffer.from(extension!, 'base64')).digest('hex'));
    }, LIMIT);

    it('builds the program and packs the extension from the checkout it is run in, not the one this script is in, and names that commit', async () => {
      const { setup, port } = await copyOnPc();
      await fakeCopy(port, { live: BROWSER_LIVE });
      const builtFrom: string[] = [];
      const packedFrom: string[] = [];
      const { code, output } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--test-browser'], {
        workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]), checkoutState: null,
        buildBundle: (_write, root) => { builtFrom.push(root); return gzipSync(WORKER_PROGRAM); },
        packExtension: (_write, root) => { packedFrom.push(root); return gzipSync('extension'); },
      });
      expect(code).toBe(0);
      expect(builtFrom).toEqual([setup.root]);
      expect(packedFrom).toEqual([setup.root]);
      expect(setup.root).not.toBe(SCRIPT_CHECKOUT);
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: setup.root, encoding: 'utf8' }).trim();
      expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!).checkoutProgram).toEqual({
        commit: head, uncommittedChanges: true, bundleSha256: createHash('sha256').update(gzipSync(WORKER_PROGRAM)).digest('hex'),
      });
    }, LIMIT);

    it('does not call the start done when the Windows side names another extension than the one this checkout sent, and undoes it', async () => {
      const other = await startWithBrowser('browser-other-extension');
      expect(other.code).toBe(1);
      expect(other.output).toContain('extension "0000000000000000000000000000000000000000000000000000000000000000" where this checkout sent ');
      expect(other.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      expect(other.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${other.port} [0-9a-f]{32}$`, 'm'));
    }, LIMIT);

    it('sends nothing to the PC when the checkout\'s extension cannot be packed', async () => {
      const { setup, port } = await copyOnPc();
      await fakeCopy(port, { live: BROWSER_LIVE });
      const failed = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--test-browser'], {
        workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
        packExtension: (write) => { write('dev-app: the browser extension of this checkout could not be packed: boom\n'); return null; },
      });
      expect(failed.code).toBe(1);
      expect(failed.output).toContain('could not be packed');
      expect(failed.sshLog).not.toContain('devapp-worker-start');
    }, LIMIT);

    it('waits for the copy to list the node with browser automation, the relay and a running test browser, and puts that in the receipt', async () => {
      const { code, output, expressions } = await startWithBrowser();
      expect(code).toBe(0);
      const wait = expressions.find(expression => expression.includes('node.lastHeartbeat'))!;
      expect(wait).toContain('node.hasBrowserMcp === true && node.hasExtensionRelay === true');
      expect(wait).toContain("browser.state === 'running'");
      expect(wait).toContain("tab.state === 'shared'");
      expect(wait).toContain("tab.state === 'failed'");
      expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!)).toMatchObject({
        nodeId: WORKER_ID,
        testBrowser: { state: 'running', sharedTab: 'shared', extensionVersion: '0.2.70', signedIn: false, installedRelayUnchanged: true, copyShowsNodeConnected: true,
          hostEntry: 'com.ai_orchestrator.browser_gateway_relay_test_0123456789ab' },
      });
    }, LIMIT);

    it('the real wait needs the relay registration ok or repaired and the copy\'s own health showing a request that reached it once everything else was ready, not only a shared tab', async () => {
      const { expressions } = await startWithBrowser();
      const wait = expressions.find(expression => expression.includes('node.lastHeartbeat'))!;
      const start = 1_000_000;
      // Runs the wait the copy would run, against a node that moves through `shapes` one listing at a time (the last one repeats),
      // on a clock that moves 2 seconds per pause. `health` is the copy's Browser Gateway row for the node: `pollAt` is when a
      // request from the extension last reached the copy, given to the wait as an age, as the copy gives it.
      interface Shape { status?: string; relay?: Record<string, unknown>; health?: 'unread' | 'unlisted' | Record<string, unknown> }
      const evaluate = async (shapes: Shape[]) => {
        let call = 0;
        let clock = start;
        let healthReads = 0;
        const shapeNow = () => shapes[Math.min(call - 1, shapes.length - 1)]!;
        const remoteNodeList = async () => {
          const { relay, health: _health, ...rest } = shapes[Math.min(call, shapes.length - 1)]!;
          call += 1;
          return { data: [{
            id: WORKER_ID, status: 'connected', platform: 'win32', lastHeartbeat: clock, hasBrowserMcp: true, hasExtensionRelay: true, ...rest,
            extensionRelay: { extensionVersion: '0.2.70', testBrowser: { state: 'running', sharedTab: { state: 'shared' } }, ...relay },
          }] };
        };
        const browserGetHealth = async () => {
          healthReads += 1;
          const health = shapeNow().health ?? { channelState: 'fresh', commandsDeliverable: true };
          if (health === 'unread') return { success: false, error: { message: 'gateway unavailable' } };
          const { pollAt, ...row } = health as { pollAt?: number };
          const nodes = health === 'unlisted' ? [] : [{ nodeId: WORKER_ID, ...row, ...(pollAt === undefined ? {} : { coordinatorPollAgeMs: clock - pollAt }) }];
          return { success: true, data: { outcome: 'succeeded', data: { remoteExtensions: { nodes } } } };
        };
        const run = new Function('window', 'setTimeout', 'Date', `return ${wait};`);
        const result = await (run({ electronAPI: { remoteNodeList, browserGetHealth } }, (resolve: () => void) => { clock += 2000; resolve(); }, { now: () => clock }) as Promise<{ node?: unknown; error?: string }>);
        return { result, healthReads };
      };
      const ok = { registration: 'ok' };
      const deliverable = (pollAt?: number) => ({ channelState: 'fresh', commandsDeliverable: true, ...(pollAt === undefined ? {} : { pollAt }) });
      // A browser whose requests reach the copy: one arrives after the listing where everything else was ready.
      for (const registration of ['ok', 'repaired']) {
        expect((await evaluate([{ relay: { registration }, health: deliverable(start - 5000) }, { relay: { registration }, health: deliverable(start + 1000) }])).result)
          .toMatchObject({ node: { testBrowser: { state: 'running', sharedTab: 'shared', channelState: 'fresh', commandsDeliverable: true } } });
      }
      // The verifier's case: the worker's relay contact keeps moving, but the copy says nothing it sent is reaching it.
      const notForwarding = await evaluate([
        { relay: { ...ok, lastExtensionContactAt: start }, health: { channelState: 'relay_not_forwarding', commandsDeliverable: false, commandsUndeliverableReason: 'relay_not_forwarding', pollAt: start - 3_600_000 } },
        { relay: { ...ok, lastExtensionContactAt: start + 10_000 }, health: { channelState: 'relay_not_forwarding', commandsDeliverable: false, commandsUndeliverableReason: 'relay_not_forwarding', pollAt: start - 3_600_000 } },
      ]);
      expect(notForwarding.healthReads).toBeGreaterThan(0);
      expect(notForwarding.result).toEqual({ error: expect.stringMatching(/extension channel is relay_not_forwarding with commands not deliverable \(relay_not_forwarding\) after 90 seconds/) });
      // Requests reach the copy but nothing comes back.
      expect((await evaluate([{ relay: ok, health: { channelState: 'commands_unanswered', commandsDeliverable: false, commandsUndeliverableReason: 'commands_unanswered', pollAt: start + 1000 } }])).result)
        .toEqual({ error: expect.stringMatching(/channel is commands_unanswered with commands not deliverable \(commands_unanswered\)/) });
      // The copy's grace for a node that has just connected: fresh, but no request from the extension has reached it.
      expect((await evaluate([{ relay: ok, health: deliverable() }])).result)
        .toEqual({ error: expect.stringMatching(/no request from the extension has reached the copy after 90 seconds/) });
      // A request from before everything else was ready, which never moves on, does not count.
      expect((await evaluate([{ relay: ok, health: deliverable(start - 1000) }])).result)
        .toEqual({ error: expect.stringMatching(/has reached the copy since the registration and the test browser were ready after 90 seconds/) });
      // One that reached the copy while the registration had failed does not count once it recovers; a later one does.
      expect((await evaluate([{ relay: { registration: 'error' }, health: deliverable(start) }, { relay: ok, health: deliverable(start + 1000) }])).result)
        .toEqual({ error: expect.stringMatching(/since the registration and the test browser were ready/) });
      expect((await evaluate([{ relay: { registration: 'error' }, health: deliverable(start) }, { relay: ok, health: deliverable(start + 1000) },
        { relay: ok, health: deliverable(start + 3000) }])).result)
        .toMatchObject({ node: { testBrowser: { state: 'running' } } });
      // The same while the test browser was not yet running, and the health is not read until everything else is ready.
      const starting = await evaluate([{ relay: { ...ok, testBrowser: { state: 'starting' } }, health: deliverable(start + 1) }, { relay: ok, health: deliverable(start + 1) }]);
      expect(starting.result).toEqual({ error: expect.stringMatching(/since the registration and the test browser were ready/) });
      // A registration that is not ok or repaired fails however the channel looks, and the health is never read.
      const failedRegistration = await evaluate([{ relay: { registration: 'error', registrationError: 'windows_native_messaging_registration_failed' }, health: deliverable(start + 1000) }]);
      expect(failedRegistration.result).toEqual({ error: expect.stringMatching(/registration is error \(windows_native_messaging_registration_failed\) after 90 seconds/) });
      expect(failedRegistration.healthReads).toBe(0);
      expect((await evaluate([{ relay: { registration: 'contested', registrationError: 'foreign_registry_key' }, health: deliverable(start + 1000) }])).result)
        .toEqual({ error: expect.stringMatching(/registration is contested \(foreign_registry_key\)/) });
      // A health the copy cannot give, or one without the node, is not ready.
      expect((await evaluate([{ relay: ok, health: 'unread' }])).result).toEqual({ error: expect.stringMatching(/browser health could not be read after 90 seconds/) });
      expect((await evaluate([{ relay: ok, health: 'unlisted' }])).result).toEqual({ error: expect.stringMatching(/browser health does not list the node's extension channel/) });
      // A disconnected node fails however fresh its channel looks.
      expect((await evaluate([{ status: 'disconnected', relay: ok, health: deliverable(start + 1000) }])).result)
        .toEqual({ error: expect.stringMatching(/the node is disconnected/) });
    }, LIMIT);

    it('puts the test browser last, after the other options', async () => {
      const { sshLog } = await startWithBrowser('pass', ['--remote-checks']);
      expect(sshLog).toMatch(/devapp-worker-start \d+ 49791 [0-9a-f]{32} - - - linux-space - test-browser$/m);
    }, LIMIT);

    it('does not call the start done when the copy shows a refused or not yet running test browser, and stops the worker it made', async () => {
      const refused = await startWithBrowser('pass', [], { error: 'the worker test browser is refused: test_browser_extension_has_no_test_bridge' });
      expect(refused.code).toBe(1);
      expect(refused.output).toContain('connected with a running test browser that reaches it: the worker test browser is refused: test_browser_extension_has_no_test_bridge');
      expect(refused.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      // The browser and its registry entry are not left on the PC: the far side is asked to stop the worker, and its node is revoked.
      expect(refused.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${refused.port} 49791 .*test-browser$[\\s\\S]*^pc: .* devapp-worker-stop ${refused.port} [0-9a-f]{32}$`, 'm'));
      expect(refused.expressions.some(expression => expression.includes(`remoteNodeRevokeNode("${WORKER_ID}")`))).toBe(true);
      expect(refused.output).toContain('The worker was stopped, its folder and registry entry removed and its node revoked.');
      // The verifier's case: the relay never reaches the copy in the wait, and the stop cannot be confirmed.
      const unclean = await startWithBrowser('unclean', [], { error: 'no request from the extension has reached the copy after 90 seconds' });
      expect(unclean.code).toBe(1);
      expect(unclean.sshLog).toMatch(/^pc: .* devapp-worker-stop \d+ [0-9a-f]{32}$/m);
      expect(unclean.output).toContain(`no request from the extension has reached the copy after 90 seconds. Its clean-up could not be confirmed: run worker-stop --port ${unclean.port}.`);
    }, LIMIT);

    it('says so when the stop that undoes a failed start finds the real workers\' registrations changed, as no later stop will', async () => {
      const changed = await startWithBrowser('stop-relay-changed', [], { error: 'no request from the extension has reached the copy after 90 seconds' });
      expect(changed.code).toBe(1);
      expect(changed.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${changed.port} [0-9a-f]{32}$`, 'm'));
      expect(changed.output).toContain('stopping the worker found that the real workers\' browser registrations on the Windows PC changed while it ran (worker-stop will not report this again)');
      expect(changed.output).toContain(`Its clean-up could not be confirmed: run worker-stop --port ${changed.port}.`);
    }, LIMIT);

    it('does not claim a failed start\'s node revoked when the copy is still there but stops listing a page to ask', async () => {
      const { setup, port } = await copyOnPc();
      const expressions = await fakeCopy(port, { live: { error: 'no request from the extension has reached the copy after 90 seconds' }, pages: 'none-after-live' });
      const failed = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--test-browser'], {
        workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
      });
      expect(failed.code).toBe(1);
      expect(failed.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} [0-9a-f]{32}$`, 'm'));
      expect(expressions.some(expression => expression.includes('remoteNodeRevokeNode'))).toBe(false);
      expect(failed.output).toContain(`the worker's node ${WORKER_ID} could not be revoked in the copy (the copy lists no page to ask)`);
      expect(failed.output).toContain(`Its clean-up could not be confirmed: run worker-stop --port ${port}.`);
      expect(failed.output).not.toContain('its node revoked');
    }, LIMIT);

    it('does not call the start done when the real workers\' registrations changed or no own entry was made, and stops the worker it made', async () => {
      const changed = await startWithBrowser('browser-relay-changed');
      expect(changed.code).toBe(1);
      expect(changed.output).toContain('installedRelayUnchanged false');
      expect(changed.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      expect(changed.sshLog).toMatch(/^pc: .* devapp-worker-stop \d+ [0-9a-f]{32}$/m);
      const none = await startWithBrowser('browser-no-entry');
      expect(none.code).toBe(1);
      expect(none.output).toContain('host entries []');
      expect(none.sshLog).toMatch(/^pc: .* devapp-worker-stop \d+ [0-9a-f]{32}$/m);
    }, LIMIT);

    it('without the flag: no program is built, and a stop that finds the real workers\' entries changed is not clean', async () => {
      const { setup, port } = await copyOnPc();
      await fakeCopy(port);
      const plain = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791'], { workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]) });
      expect(plain.sshLog).not.toContain('test-browser');
      expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(plain.output)![1]!)).not.toHaveProperty('testBrowser');
      const stopped = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'stop-relay-changed' });
      expect(stopped.code).toBe(1);
      expect(stopped.output).toContain('the real workers\' browser registrations changed while it ran');
    }, LIMIT);
  });

  it('defaults the stand-in\'s work time, and keeps the sign-in account and address in their places', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const { code, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in', '--codex-login-identity', 'someone@example.org'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} someone@example.org - 120$`, 'm'));
  }, LIMIT);

  it('stops before the PC is asked anything when the worker program cannot be built, and builds nothing without the flag', async () => {
    const { setup, port } = await copyOnPc();
    const built: string[] = [];
    const failed = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
      buildBundle: (write) => { built.push('tried'); write('dev-app: the worker program could not be built from this checkout: boom\n'); return null; },
    });
    expect(built).toEqual(['tried']);
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('could not be built');
    expect(failed.sshLog).not.toContain('devapp-worker-start');
    const plain = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
      buildBundle: () => { throw new Error('a worker without the stand-in builds nothing'); },
    });
    expect(plain.code).toBe(0);
  }, LIMIT);

  it('sends no second line and no stand-in marker without the flag, and says nothing of one in the receipt', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output } = await worker(setup, port);
    expect(code).toBe(0);
    expect(readFileSync(join(setup.fake, 'worker-token'), 'utf8')).toBe(`${TOKEN}\n`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).not.toHaveProperty('claudeStandIn');
  }, LIMIT);

  it('waits until the copy lists the stand-in worker signed in to Claude, and puts that sign-in in the receipt', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const { code, output } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    expect(code).toBe(0);
    // First the piped token is checked with the copy, then the wait for the sign-in.
    expect(expressions).toHaveLength(2);
    expect(expressions[0]).toContain('remoteNodeListPairings()');
    expect(expressions[1]).toContain('remoteNodeList()');
    expect(expressions[1]).toContain(`row.id === "${WORKER_ID}"`);
    expect(output).toContain('signed in to Claude as stand-in@example.invalid');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({
      claudeStandIn: true, claudeSignIn: { state: 'signed-in', identity: 'stand-in@example.invalid' },
    });
  }, LIMIT);

  it('fails a stand-in start, saying what the copy showed, when the copy never lists the sign-in, lists another account or does not answer', async () => {
    const start = (setup: Awaited<ReturnType<typeof copyOnPc>>['setup'], port: number) => run(setup,
      ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'],
      { workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]) });
    const never = await copyOnPc();
    await fakeCopy(never.port, { signIn: { error: 'the worker has reported no sign-ins after 180 seconds' } });
    const unreported = await start(never.setup, never.port);
    expect(unreported.code).toBe(1);
    expect(unreported.output).toContain('does not show the stand-in worker signed in to Claude: the worker has reported no sign-ins after 180 seconds');
    expect(unreported.output).toContain(`worker-stop --port ${never.port}`);
    expect(unreported.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
    const real = await copyOnPc();
    await fakeCopy(real.port, { signIn: { signIn: { ...STAND_IN_SIGNED_IN.signIn, identity: 'someone@example.org' } } });
    const other = await start(real.setup, real.port);
    expect(other.code).toBe(1);
    expect(other.output).toContain('not as the stand-in\'s placeholder account');
    expect(other.output).not.toContain('someone@example.org');
    const gone = await copyOnPc();
    const silent = await start(gone.setup, gone.port);
    expect(silent.code).toBe(1);
    expect(silent.output).toContain('the copy does not answer');
    expect(silent.sshLog).not.toContain('devapp-worker-start');
  }, LIMIT);

  it('starts no stand-in worker when the copy does not hold the piped token unused, or it runs out too soon', async () => {
    const start = (setup: Awaited<ReturnType<typeof copyOnPc>>['setup'], port: number) => run(setup,
      ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'],
      { workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]) });
    const unknown = await copyOnPc();
    const expressions = await fakeCopy(unknown.port, { pairing: { held: false } });
    const refused = await start(unknown.setup, unknown.port);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('no worker was started: the copy on port');
    expect(refused.output).toContain('holds no unused pairing token matching the one piped in');
    expect(refused.output).toContain('no quotes or JSON');
    expect(refused.sshLog).not.toContain('devapp-worker-start');
    expect(refused.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
    // Only the token's hash reaches the copy.
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain(createHash('sha256').update(TOKEN).digest('hex'));
    expect(expressions[0]).not.toContain(TOKEN);
    const brief = await copyOnPc();
    await fakeCopy(brief.port, { pairing: { held: true, expiresAt: Date.now() + 30_000 } });
    const soon = await start(brief.setup, brief.port);
    expect(soon.code).toBe(1);
    expect(soon.output).toMatch(/the pairing token piped in runs out in \d+ seconds, too soon/);
    expect(soon.sshLog).not.toContain('devapp-worker-start');
    const odd = await copyOnPc();
    await fakeCopy(odd.port, { pairing: { error: 'the copy did not list its pairing tokens' } });
    const unchecked = await start(odd.setup, odd.port);
    expect(unchecked.code).toBe(1);
    expect(unchecked.output).toContain('the pairing token could not be checked with the copy: the copy did not list its pairing tokens');
    expect(unchecked.sshLog).not.toContain('devapp-worker-start');
  }, LIMIT);

  it('the copy-side check matches only the exact token among the copy\'s unused ones, so a quoted token is refused', async () => {
    const asked = async (piped: string) => {
      const { setup, port } = await copyOnPc();
      const expressions = await fakeCopy(port, { pairing: { held: false } });
      await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'], {
        workerScenario: 'pass', secretInput: Readable.from([Buffer.from(piped)]),
      });
      return expressions[0]!;
    };
    const inPage = (expression: string, pairings: unknown) => new Function('window', `return ${expression}`)(
      { electronAPI: { remoteNodeListPairings: async () => pairings } });
    const bare = await asked(`${TOKEN}\r\n`);
    expect(await inPage(bare, { success: true, data: [{ token: 'another-token', expiresAt: 1 }, { token: TOKEN, expiresAt: 2 }] }))
      .toEqual({ held: true, expiresAt: 2 });
    expect(await inPage(bare, { success: true, data: [{ token: 'another-token', expiresAt: 1 }] })).toEqual({ held: false });
    expect(await inPage(bare, { success: false })).toEqual({ error: 'the copy did not list its pairing tokens' });
    const quoted = await asked(`"${TOKEN}"\n`);
    expect(await inPage(quoted, { success: true, data: [{ token: TOKEN, expiresAt: 2 }] })).toEqual({ held: false });
  }, LIMIT);

  it('the copy-side wait keeps asking until the node reports Claude signed in, and says what it last saw when it gives up', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    const node = (signIns?: unknown[]) => ({ id: WORKER_ID, capabilities: signIns ? { signIns } : {} });
    const inPage = async (answers: unknown[][]) => {
      let asked = 0;
      const window = { electronAPI: { remoteNodeList: async () => ({ success: true, data: answers[Math.min(asked++, answers.length - 1)] }) } };
      // Each try waits 2 seconds in the copy; here that wait is cut to nothing.
      const setTimeout = (resolve: () => void) => resolve();
      const wait = expressions.find(expression => expression.includes('capabilities.signIns'))!;
      const value = await new Function('window', 'setTimeout', `return ${wait}`)(window, setTimeout);
      return { value, asked };
    };
    const signedIn = { provider: 'claude', profileId: 'legacy', state: 'signed-in', identity: 'stand-in@example.invalid' };
    const later = await inPage([[], [node()], [node([{ ...signedIn, state: 'unknown' }])], [node([signedIn])]]);
    expect(later).toEqual({ value: { signIn: signedIn }, asked: 4 });
    const none = await inPage([[node()]]);
    expect(none.value).toEqual({ error: 'the worker has reported no sign-ins after 180 seconds' });
    expect(none.asked).toBe(91);
    expect((await inPage([[node([{ ...signedIn, state: 'signed-out' }])]])).value).toEqual({ error: 'Claude is signed-out after 180 seconds' });
    expect((await inPage([[]])).value).toEqual({ error: 'the node is not listed after 180 seconds' });
  }, LIMIT);

  it('holds a worker without revoking it, and brings the same node back', async () => {
    const { setup, port } = await copyOnPc();
    expect((await worker(setup, port)).code).toBe(0);
    const held = await run(setup, ['worker-hold', '--port', String(port)]);
    expect(held.code).toBe(0);
    expect(held.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-hold ${port}$`, 'm'));
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(held.output)![1])).toMatchObject({ status: 'held', processGone: true, nodeId: WORKER_ID });
    expect(held.output).toContain('is held');
    // Nothing was stopped or removed, so the record that the copy has a worker is still there.
    expect(held.sshLog).not.toContain('devapp-worker-stop');
    const expressions = await fakeCopy(port);
    const back = await run(setup, ['worker-resume', '--port', String(port)]);
    expect(back.code).toBe(0);
    expect(back.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-resume ${port}$`, 'm'));
    expect(back.output).toContain(`is back as node ${WORKER_ID}`);
    // Done only once the copy itself lists that node as connected.
    expect(expressions.find(expression => expression.includes('node.lastHeartbeat'))).toContain(JSON.stringify(WORKER_ID));
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(back.output)![1])).toMatchObject({ status: 'resumed', nodeId: WORKER_ID, copyShowsNodeConnected: true });
  }, LIMIT);

  it('does not call a resume done, joined or not, until the copy lists the node as connected', async () => {
    for (const workerScenario of ['pass', 'resume-joined']) {
      const { setup, port } = await copyOnPc();
      await fakeCopy(port, { live: { error: 'the node is disconnected after 30 seconds' } });
      const back = await run(setup, ['worker-resume', '--port', String(port)], { workerScenario });
      expect(back.code, workerScenario).toBe(1);
      expect(back.output).toContain(`the worker for port ${port} was not confirmed back: the copy does not show it connected: the node is disconnected after 30 seconds`);
      expect(back.output).not.toContain('is back as node');
      expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(back.output)![1])).toMatchObject({ status: 'resumed', copyShowsNodeConnected: false });
    }
    // A resume that names no node cannot be confirmed either.
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const unnamed = await run(setup, ['worker-resume', '--port', String(port)], { workerScenario: 'resume-no-node' });
    expect(unnamed.code).toBe(1);
    expect(unnamed.output).toContain('the PC did not say which node the worker is');
  }, LIMIT);

  it('does not call a hold done when the processes could not be confirmed gone, or a resume done when the worker would not register', async () => {
    const { setup, port } = await copyOnPc();
    const unclean = await run(setup, ['worker-hold', '--port', String(port)], { workerScenario: 'hold-unclean' });
    expect(unclean.code).toBe(1);
    expect(unclean.output).toContain('was not held');
    const failed = await run(setup, ['worker-resume', '--port', String(port)], { workerScenario: 'resume-fails' });
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('did not register with the coordinator');
    const none = await run(setup, ['worker-hold', '--port', String(port)], { workerScenario: 'none' });
    expect(none.code).toBe(1);
    expect(none.output).toContain('there is no worker here for that port');
  }, LIMIT);

  it('says plainly when the PC gives no answer to a hold or a resume, and refuses a resume with no copy', async () => {
    const { setup, port } = await copyOnPc();
    const lost = await run(setup, ['worker-hold', '--port', String(port)], { workerScenario: 'lost' });
    expect(lost.code).toBe(1);
    expect(lost.output).toContain('gave no answer to worker-hold');
    const noCopy = await run(setUp({}, { pc: true }), ['worker-resume', '--port', String(await freePort())]);
    expect(noCopy.code).toBe(1);
    expect(noCopy.sshLog).not.toContain('devapp-worker-resume');
  }, LIMIT);

  it('takes one of status, off or on for worker-linux-space, and nothing else', () => {
    for (const wanted of ['status', 'off', 'on']) {
      expect(parse(['worker-linux-space', wanted, '--port', '9444']).options.linuxSpace).toBe(wanted);
    }
    expect(() => parse(['worker-linux-space', '--port', '9444'])).toThrow(/takes status, off, on/);
    for (const extra of [['paused'], ['OFF'], ['off', 'on'], ['off', '--remote-checks'], ['off', '--coordinator-port', '49791']]) {
      expect(() => parse(['worker-linux-space', ...extra, '--port', '9444']), extra.join(' ')).toThrow(/doesn't take/);
    }
    expect(() => parse(['worker-linux-space', 'off'])).toThrow(/--port/);
    expect(() => parse(['worker-stop', 'off', '--port', '9444'])).toThrow(/doesn't take/);
  });

  it('switches the Linux space of a worker off and on, and reads it, saying what the worker\'s config now holds', async () => {
    const { setup, port } = await copyOnPc();
    for (const [wanted, testRuns, said] of [['off', false, 'test runs are off'], ['status', true, 'test runs are on'], ['on', true, 'test runs are on']] as const) {
      const ran = await run(setup, ['worker-linux-space', wanted, '--port', String(port)]);
      expect(ran.code, wanted).toBe(0);
      expect(ran.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-linux-space ${port} ${wanted}$`, 'm'));
      const receipts = [...ran.output.matchAll(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/gm)];
      expect(JSON.parse(receipts.at(-1)![1]!)).toMatchObject({ port, asked: wanted, status: 'linux-space', testRuns, label: "the Windows PC's Linux space" });
      expect(ran.output).toContain(said);
      // It changes a setting only: the worker is neither stopped nor revoked.
      expect(ran.sshLog).not.toContain('devapp-worker-stop');
    }
  }, LIMIT);

  it('does not call the switch done when the worker has no config, the file does not show it, or the PC gives no answer', async () => {
    const { setup, port } = await copyOnPc();
    const none = await run(setup, ['worker-linux-space', 'off', '--port', String(port)], { workerScenario: 'no-checks' });
    expect(none.code).toBe(1);
    expect(none.output).toContain('was not set: that worker was not started with --remote-checks');
    const unapplied = await run(setup, ['worker-linux-space', 'off', '--port', String(port)], { workerScenario: 'switch-unapplied' });
    expect(unapplied.code).toBe(1);
    expect(unapplied.output).toContain('its config does not show what was asked');
    const lost = await run(setup, ['worker-linux-space', 'status', '--port', String(port)], { workerScenario: 'lost' });
    expect(lost.code).toBe(1);
    expect(lost.output).toContain('gave no answer to worker-linux-space');
  }, LIMIT);

  /** A copy on the test Mac, as a check that needs a signed-in AI tool starts one, with the PC beside it. */
  async function copyOnMac() {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--mac'])).code).toBe(0);
    addWorkerFiles(setup.root);
    return { setup, port };
  }
  const tokenPipe = () => Readable.from([Buffer.from(`${TOKEN}\n`)]);

  it('joins a copy on the test Mac: the Mac names its Tailscale address, and the PC\'s worker is started at it', async () => {
    const { setup, port } = await copyOnMac();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-coordinator ${port} 49791$[\\s\\S]*^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - 100\\.101\\.102\\.103$`, 'm'));
    expect(sshLog).not.toMatch(/^far: .* devapp-worker-start /m);
    expect(readFileSync(join(setup.fake, 'worker-token'), 'utf8')).toBe(`${TOKEN}\n`);
    expect(sshLog).not.toContain(TOKEN);
    expect(output).not.toContain(TOKEN);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!)).toMatchObject({
      computer: 'windows-pc', copyComputer: 'far', coordinatorAddress: '100.101.102.103', port, nodeId: WORKER_ID,
    });
    // Kept until the worker is confirmed stopped, so a stop of the copy finds it.
    expect(JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.worker.json`), 'utf8'))).toMatchObject({ host: 'pc', copyHost: 'far', port });
  }, LIMIT);

  it('puts the Codex sign-in account before the address for a copy on the Mac', async () => {
    const { setup, port } = await copyOnMac();
    const { code, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--codex-login-identity', 'someone@example.org'], {
      workerScenario: 'pass', secretInput: tokenPipe(),
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} someone@example.org 100\\.101\\.102\\.103$`, 'm'));
  }, LIMIT);

  describe('--checkout-program', () => {
    const BASE = ['worker-start', '--port', '9444', '--coordinator-port', '49791'];
    const ADDRESS = 'someone@example.org';
    /** The node as a copy lists it: connected now, with what the worker reported. */
    const node = (capabilities: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      ({ id: WORKER_ID, status: 'connected', lastHeartbeat: Date.now() + 600_000, capabilities, ...extra });
    const REPORTED = {
      claudeLinearRun: 1, claudeReplyOnly: 1,
      signIns: [
        { provider: 'claude', profileId: 'legacy', state: 'signed-out' },
        { provider: 'claude', profileId: 'work-1234', state: 'signed-in', identity: ADDRESS },
        { provider: 'codex', profileId: 'legacy', state: 'signed-in' },
      ],
    };
    const start = (setup: Setup, port: number, options: Parameters<typeof run>[2] = {}) =>
      run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--checkout-program'], {
        secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]), ...options,
      });
    const receiptOf = (output: string) => JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!) as Record<string, unknown>;

    it('is for worker-start alone, and never goes with a sign-in of the worker\'s own or a way to make one', () => {
      expect(parse(BASE).options.checkoutProgram).toBe(false);
      expect(parse([...BASE, '--checkout-program']).options.checkoutProgram).toBe(true);
      expect(parse([...BASE, '--checkout-program', '--tls', '--remote-checks']).options).toMatchObject({ checkoutProgram: true, tls: true, remoteChecks: true });
      for (const other of [['--claude-stand-in'], ['--test-browser'], ['--codex-login-identity', ADDRESS]]) {
        expect(() => parse([...BASE, '--checkout-program', ...other]), other[0]).toThrow(/uses the PC's own sign-ins/);
      }
      for (const action of ['worker-stop', 'worker-hold', 'worker-resume']) {
        expect(() => parse([action, '--port', '9444', '--checkout-program'])).toThrow(/doesn't take/);
      }
    });

    it('sends this checkout\'s program on stdin and reports the commit, the program, the copy\'s two flags and each Claude sign-in without its account', async () => {
      const { setup, port } = await copyOnPc();
      const expressions = await fakeCopy(port, { nodeLists: [[node(REPORTED)]] });
      const { code, output, sshLog } = await start(setup, port);
      expect(code).toBe(0);
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - - - - - - checkout-program$`, 'm'));
      const [token, program, ...rest] = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
      expect(token).toBe(TOKEN);
      expect(rest).toEqual(['']);
      expect(gunzipSync(Buffer.from(program!, 'base64')).equals(WORKER_PROGRAM)).toBe(true);
      expect(sshLog).not.toContain(TOKEN);
      expect(receiptOf(output)).toMatchObject({
        nodeId: WORKER_ID, copyShowsNodeConnected: true, installedRelayUnchanged: true,
        checkoutProgram: { ...CHECKOUT, bundleSha256: createHash('sha256').update(gzipSync(WORKER_PROGRAM)).digest('hex') },
        claudeLinearRun: 1, claudeReplyOnly: 1,
      });
      expect(receiptOf(output)['claudeSignIns']).toEqual([{ profileId: 'legacy', state: 'signed-out' }, { profileId: 'work-1234', state: 'signed-in' }]);
      expect(receiptOf(output)).not.toHaveProperty('claudeStandIn');
      expect(output).toContain('Claude sign-ins on the worker: legacy signed-out, work-1234 signed-in.');
      expect(output).not.toContain(ADDRESS);
      // The token check with the copy, then the readback.
      expect(expressions).toHaveLength(2);
    }, LIMIT);

    it('waits for the sign-ins the worker reports after joining, and says so when none came', async () => {
      const later = await copyOnPc();
      await fakeCopy(later.port, { nodeLists: [[], [node({ claudeLinearRun: 1 })], [node(REPORTED)]] });
      const arrived = await start(later.setup, later.port);
      expect(arrived.code).toBe(0);
      expect(receiptOf(arrived.output)).toMatchObject({ claudeReplyOnly: 1, claudeSignIns: [{ profileId: 'legacy', state: 'signed-out' }, { profileId: 'work-1234', state: 'signed-in' }] });

      const never = await copyOnPc();
      await fakeCopy(never.port, { nodeLists: [[node({})]] });
      const silent = await start(never.setup, never.port);
      expect(silent.code).toBe(0);
      // A program that advertises neither flag is reported as that, not left out.
      expect(receiptOf(silent.output)).toMatchObject({ claudeLinearRun: null, claudeReplyOnly: null, claudeSignIns: null });
      expect(silent.output).toContain('had not reported its Claude sign-ins');
    }, LIMIT);

    it('fails, saying how to stop the worker, when the copy does not list it as connected', async () => {
      for (const [list, said] of [
        [[], 'the node is not listed'],
        [[node(REPORTED, { lastHeartbeat: 0 })], 'no longer hears from the node'],
        [[node(REPORTED, { status: 'disconnected' })], 'no longer hears from the node (disconnected)'],
      ] as const) {
        const { setup, port } = await copyOnPc();
        await fakeCopy(port, { nodeLists: [[...list]] });
        const { code, output } = await start(setup, port);
        expect(code, said).toBe(1);
        expect(output).toContain(said);
        expect(output).toContain(`worker-stop --port ${port}`);
        expect(output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      }
    }, LIMIT);

    it('refuses a Windows answer that does not say it runs this program, or that the real workers\' browser registrations changed', async () => {
      for (const workerScenario of ['checkout-unreported', 'checkout-relay-changed']) {
        const { setup, port } = await copyOnPc();
        await fakeCopy(port, { nodeLists: [[node(REPORTED)]] });
        const { code, output } = await start(setup, port, { workerScenario });
        expect(code, workerScenario).toBe(1);
        expect(output).toContain('its own answer is not the expected one');
        expect(output).toContain(`worker-stop --port ${port}`);
        expect(output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      }
    }, LIMIT);

    it('asks the PC nothing when the commit cannot be read or the program cannot be built', async () => {
      const { setup, port } = await copyOnPc();
      const noCommit = await start(setup, port, {
        checkoutState: (write) => { write('dev-app: git could not say which commit this checkout is at, so no worker was started: boom\n'); return null; },
        buildBundle: () => { throw new Error('nothing is built without a commit'); },
      });
      expect(noCommit.code).toBe(1);
      expect(noCommit.sshLog).not.toContain('devapp-worker-start');
      const noProgram = await start(setup, port, { buildBundle: () => null });
      expect(noProgram.code).toBe(1);
      expect(noProgram.sshLog).not.toContain('devapp-worker-start');
    }, LIMIT);

    it('builds from the checkout it is run in, as start does, and reads that checkout\'s commit with git', async () => {
      const { setup, port } = await copyOnPc();
      await fakeCopy(port, { nodeLists: [[node(REPORTED)]] });
      const builtFrom: (string | undefined)[] = [];
      const { code, output } = await start(setup, port, {
        checkoutState: null, buildBundle: (_write, root) => { builtFrom.push(root); return gzipSync(WORKER_PROGRAM); },
      });
      expect(code).toBe(0);
      expect(builtFrom).toEqual([setup.root]);
      expect(setup.root).not.toBe(SCRIPT_CHECKOUT);
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: setup.root, encoding: 'utf8' }).trim();
      expect(receiptOf(output)['checkoutProgram']).toMatchObject({ commit: head, uncommittedChanges: expect.any(Boolean) });
    }, LIMIT);

    it('is refused outside a Harness checkout, before anything is built', async () => {
      const { setup, port } = await copyOnPc();
      const { code, output, sshLog } = await start(setup, port, {
        cwd: setup.base, buildBundle: () => { throw new Error('nothing is built outside a checkout'); },
      });
      expect(code).not.toBe(0);
      expect(output).toContain('from inside a Harness checkout');
      expect(sshLog).not.toContain('devapp-worker-start');
    }, LIMIT);

    it('keeps the verified link for a copy on the test Mac', async () => {
      const { setup, port } = await copyOnMac();
      await fakeCopy(port, { nodeLists: [[node(REPORTED)]] });
      const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--checkout-program', '--tls'], { secretInput: tokenPipe() });
      expect(code).toBe(0);
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - 100\\.101\\.102\\.103 - - tls - checkout-program$`, 'm'));
      expect(receiptOf(output)).toMatchObject({ verifiedTls: true, copyComputer: 'far', claudeReplyOnly: 1 });
    }, LIMIT);
  });

  const tlsStart = (setup: Setup, port: number, workerScenario = 'pass', extra: string[] = []) =>
    run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--tls', ...extra], { workerScenario, secretInput: tokenPipe() });
  const linkFiles = (setup: Setup) => ({ shellLog: () => (existsSync(join(setup.fake, 'shell.log')) ? readFileSync(join(setup.fake, 'shell.log'), 'utf8') : '') });

  it('with --tls: the copy proves its link first, then the PC gets the authority\'s public certificate and the worker joins over wss', async () => {
    const { setup, port } = await copyOnMac();
    const expressions = await fakeCopy(port);
    const { code, output, sshLog } = await tlsStart(setup, port);
    expect(code).toBe(0);
    // After the Windows answer, the copy itself is asked whether it lists that node connected now.
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain(`row.id === "${WORKER_ID}"`);
    // Order: the Tailscale address, then the proof in the copy, then the PC; the proof is asked of the copy's computer, never of the PC.
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-coordinator ${port} 49791$[\\s\\S]*^far: .* devapp-shell ${port}$[\\s\\S]*^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - 100\\.101\\.102\\.103 - - tls$`, 'm'));
    expect(sshLog).not.toMatch(/^pc: .* devapp-shell /m);
    expect(linkFiles(setup).shellLog().trim()).toBe(`node scripts/remote-checks/disposable-worker.js check-link --port ${port} --coordinator-port 49791 --tailnet-address 100.101.102.103`);
    // The token, then the certificate: both by stdin, neither in a command line or the output.
    expect(readFileSync(join(setup.fake, 'worker-token'), 'utf8')).toBe(`${TOKEN}\n${AUTHORITY_B64}\n`);
    expect(sshLog).not.toContain(AUTHORITY_B64);
    expect(sshLog).not.toContain(TOKEN);
    expect(output).not.toContain(AUTHORITY_B64);
    expect(output).not.toContain(TOKEN);
    expect(output).toContain('over verified TLS at wss://100.101.102.103:49791');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!)).toMatchObject({
      computer: 'windows-pc', copyComputer: 'far', coordinatorAddress: '100.101.102.103', nodeId: WORKER_ID, verifiedTls: true, coordinatorUrl: 'wss://100.101.102.103:49791', copyShowsNodeConnected: true,
    });
  }, LIMIT);

  it('with --tls and a stand-in Claude: the certificate follows the stand-in lines, and the positional arguments keep their places', async () => {
    const { setup, port } = await copyOnMac();
    await fakeCopy(port);
    const { code, sshLog } = await tlsStart(setup, port, 'pass', ['--claude-stand-in', '--stand-in-seconds', '45']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 [0-9a-f]{32} - 100\\.101\\.102\\.103 45 - tls$`, 'm'));
    const lines = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
    expect(lines[0]).toBe(TOKEN);
    expect(lines).toHaveLength(5);
    expect(lines[3]).toBe(AUTHORITY_B64);
  }, LIMIT);

  it('without --tls: no link check, no certificate, and no verified-link claim in the receipt', async () => {
    const { setup, port } = await copyOnMac();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(sshLog).not.toContain('devapp-shell');
    expect(readFileSync(join(setup.fake, 'worker-token'), 'utf8')).toBe(`${TOKEN}\n`);
    const receipt = JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1]!);
    expect(receipt).not.toHaveProperty('verifiedTls');
    expect(receipt).not.toHaveProperty('coordinatorUrl');
  }, LIMIT);

  it('refuses --tls for a copy on the PC itself, which is reached over loopback, before any computer is asked or the token read', async () => {
    const { setup, port } = await copyOnPc();
    const secretInput = tokenPipe();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--tls'], { secretInput });
    expect(code).toBe(1);
    expect(output).toContain('--tls is for a copy on the test Mac');
    expect(sshLog).not.toContain('devapp-worker-start');
    expect(sshLog).not.toContain('devapp-shell');
    expect(secretInput.readableFlowing).toBeNull();
  }, LIMIT);

  it('starts nothing, reads no token and keeps no record when the copy cannot prove its link is verified TLS', async () => {
    const { setup, port } = await copyOnMac();
    writeFileSync(join(setup.fake, 'check-link-far'), 'disposable-worker: nothing on 100.101.102.103 port 49791 answers TLS that the disposable certificate verifies for that address\n');
    writeFileSync(join(setup.fake, 'check-link-code-far'), '1');
    const secretInput = tokenPipe();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--tls'], { secretInput });
    expect(code).toBe(1);
    expect(output).toContain('the link to the copy on the test Mac is not verified TLS, so no worker was started: nothing on 100.101.102.103 port 49791 answers TLS');
    expect(sshLog).not.toContain('devapp-worker-start');
    expect(secretInput.readableFlowing).toBeNull();
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
  }, LIMIT);

  it('trusts no answer that is not a verified receipt for this address carrying exactly one authority certificate', async () => {
    const { setup, port } = await copyOnMac();
    const receipt = (fields: Record<string, unknown>) => `AIO_DISPOSABLE_WORKER_RECEIPT ${JSON.stringify({ action: 'check-link', address: '100.101.102.103', coordinatorPort: 49791, verifiedTls: true, ca: AUTHORITY_B64, ...fields })}\n`;
    const text = (value: string) => Buffer.from(value).toString('base64');
    const answers: Array<[string, string]> = [
      ['another address', receipt({ address: '100.101.102.104' })],
      ['not verified', receipt({ verifiedTls: false })],
      ['no certificate', receipt({ ca: undefined })],
      ['a leaf, not an authority', receipt({ ca: text(LEAF_PEM) })],
      ['a key', receipt({ ca: text(AUTHORITY_PEM.replace(/CERTIFICATE/g, 'PRIVATE KEY')) })],
      ['two certificates', receipt({ ca: text(AUTHORITY_PEM + AUTHORITY_PEM) })],
      ['not JSON', 'AIO_DISPOSABLE_WORKER_RECEIPT {nope\n'],
      ['no receipt', 'disposable-worker: fine\n'],
    ];
    for (const [name, answer] of answers) {
      writeFileSync(join(setup.fake, 'check-link-far'), answer);
      const secretInput = tokenPipe();
      const refused = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--tls'], { secretInput });
      expect(refused.code, name).toBe(1);
      expect(refused.output, name).toContain('is not verified TLS, so no worker was started');
      expect(refused.sshLog, name).not.toContain('devapp-worker-start');
      expect(secretInput.readableFlowing, name).toBeNull();
    }
  }, LIMIT);

  it('does not call a --tls start a success unless the Windows side reports the worker joined over the wss address and proved its certificate check is enforced', async () => {
    const { setup, port } = await copyOnMac();
    await fakeCopy(port);
    for (const scenario of ['tls-unreported', 'tls-wrong-url', 'tls-unenforced']) {
      const { code, output } = await tlsStart(setup, port, scenario);
      expect(code, scenario).toBe(1);
      expect(output, scenario).toContain('did not report a verified link at wss://100.101.102.103:49791 that it proved it enforces');
      expect(output, scenario).toContain('worker-stop');
      expect(output, scenario).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
    }
  }, LIMIT);

  it('does not call a --tls start a success when the copy does not show the worker connected now, whatever the Windows side said earlier', async () => {
    const { setup, port } = await copyOnMac();
    await fakeCopy(port, { live: { error: 'the node is disconnected after 30 seconds' } });
    const { code, output } = await tlsStart(setup, port);
    expect(code).toBe(1);
    expect(output).toContain('the copy does not show the Windows worker connected over verified TLS: the node is disconnected after 30 seconds');
    expect(output).toContain('worker-stop');
    expect(output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
  }, LIMIT);

  it('the copy-side check needs the node listed as connected and heard from recently, and says what it last saw', async () => {
    const { setup, port } = await copyOnMac();
    const expressions = await fakeCopy(port);
    await tlsStart(setup, port);
    const check = expressions.find(expression => expression.includes('node.lastHeartbeat'))!;
    const inPage = async (answers: unknown[][]) => {
      let asked = 0;
      const window = { electronAPI: { remoteNodeList: async () => ({ success: true, data: answers[Math.min(asked++, answers.length - 1)] }) } };
      // Each try waits 2 seconds in the copy; here that wait is cut to nothing.
      const setTimeout = (resolve: () => void) => resolve();
      return { value: await new Function('window', 'setTimeout', `return ${check}`)(window, setTimeout), asked };
    };
    const row = (fields: Record<string, unknown>) => ({ id: WORKER_ID, platform: 'win32', ...fields });
    const now = Date.now();
    expect(await inPage([[], [row({ status: 'connecting' })], [row({ status: 'connected', lastHeartbeat: now })]]))
      .toEqual({ value: { node: { status: 'connected', platform: 'win32' } }, asked: 3 });
    expect((await inPage([[row({ status: 'disconnected', lastHeartbeat: now })]])).value).toEqual({ error: 'the node is disconnected after 30 seconds' });
    expect((await inPage([[row({ status: 'connected', lastHeartbeat: now - 3_600_000 })]])).value).toMatchObject({ error: expect.stringContaining('the copy last heard from the node 3600 seconds ago') });
    expect((await inPage([[]])).value).toEqual({ error: 'the node is not listed after 30 seconds' });
  }, LIMIT);

  it('starts nothing, and reads no token, when the Mac says its coordinator is not reachable from another computer', async () => {
    const { setup, port } = await copyOnMac();
    const reason = 'nothing listens on 100.101.102.103 port 49791: save the copy\'s remote nodes host as 100.101.102.103 (or 0.0.0.0)';
    writeFileSync(join(setup.fake, 'coordinator-far'), `AIO_REMOTE_RESULT ${JSON.stringify({ status: 'failed', reason })}\n`);
    const secretInput = tokenPipe();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791'], { secretInput });
    expect(code).toBe(1);
    expect(output).toContain(`a worker on the PC cannot join the copy on the test Mac: ${reason}`);
    expect(sshLog).not.toContain('devapp-worker-start');
    expect(secretInput.readableFlowing).toBeNull();
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
  }, LIMIT);

  it('refuses an address that is not a Tailscale address, or no answer at all, sending nothing to the PC', async () => {
    const { setup, port } = await copyOnMac();
    for (const address of ['192.168.1.5', '127.0.0.1', '100.63.255.255', '100.128.0.1', '100.100.100.256', '100.100.100.100;id', '10.0.0.1', 'hostname']) {
      writeFileSync(join(setup.fake, 'coordinator-far'), `AIO_REMOTE_RESULT ${JSON.stringify({ status: 'listening', address })}\n`);
      const refused = await worker(setup, port);
      expect(refused.code, address).toBe(1);
      expect(refused.output, address).toContain('it did not give a Tailscale address');
    }
    writeFileSync(join(setup.fake, 'coordinator-far'), '');
    const silent = await worker(setup, port);
    expect(silent.code).toBe(1);
    expect(silent.output).toContain('the test Mac gave no answer');
    expect(silent.sshLog).not.toContain('devapp-worker-start');
  }, LIMIT);

  it('stops the PC\'s worker for a Mac copy, and revokes its node in the copy', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const expressions = await fakeCopy(port);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} [0-9a-f]{32}$`, 'm'));
    expect(stopped.sshLog).not.toMatch(/^far: .* devapp-worker-stop /m);
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain(`remoteNodeRevokeNode("${WORKER_ID}")`);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
  }, LIMIT);

  it('stops the PC\'s worker before the Mac copy when the copy is stopped, so the revoke can still reach it', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const expressions = await fakeCopy(port);
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} [0-9a-f]{32}$[\\s\\S]*^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(expressions).toHaveLength(1);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(false);
  }, LIMIT);

  it('leaves running a worker made for another copy than the one a stop is for, and still stops that copy', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    // The worker's record names the copy it was made for, by the job id the copy's computer gave.
    const made = JSON.parse(readFileSync(workerRecord, 'utf8')) as Record<string, unknown>;
    expect(made).toMatchObject({ host: 'pc', copyHost: 'far', copyJob: JOB });
    writeFileSync(workerRecord, JSON.stringify({ ...made, copyJob: JOB2 }));
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain('was made for another copy than the one this stop is for, so it was left running');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(stopped.sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(existsSync(workerRecord)).toBe(true);
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(false);
  }, LIMIT);

  it('stops the worker of a copy that no longer runs on its own computer, whose folder alone is left there, naming that folder\'s job', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    await fakeCopy(port);
    rmSync(join(setup.fake, 'copy-far'));
    writeFileSync(join(setup.fake, 'load-far'), JSON.stringify({ ...QUIET, kept: true, job: JOB }));
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} [0-9a-f]{32}$[\\s\\S]*^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(stopped.sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
  }, LIMIT);

  it('leaves a newer copy alone when the first look found only the earlier copy\'s folder', async () => {
    const { setup, port } = await copyOnMac();
    rmSync(join(setup.fake, 'copy-far'));
    // The look finds the earlier copy's folder alone, with its job id; a newer start then takes the port before the stop.
    writeFileSync(join(setup.fake, 'load-far'), JSON.stringify({ ...QUIET, kept: true, job: JOB2 }));
    writeFileSync(join(setup.fake, 'during-stop'), `echo '{"tree":"y","data":"/tmp/aio-lt-spec","mode":"dev","job":"${JOB}"}' > "$(dirname "$0")/copy-far"; touch "$(dirname "$0")/stop-left"\n`);
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB2}$`, 'm'));
    expect(stopped.sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(stopped.output).toContain('a newer copy has replaced the one this stop was for');
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(true);
  }, LIMIT);

  it('leaves the worker alone when the copy\'s computer cannot be asked which copy it has', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('leaves the worker alone when no record names the copy\'s computer and that computer cannot be reached', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    // With no record of where the copy is, every computer is asked: the PC answers it has none, the Mac does not answer.
    rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    const stopped = await run(setup, ['stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.output).toContain('could not be reached');
    expect(stopped.sshLog).toMatch(/^pc: .* devapp-load /m);
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('leaves the worker alone when no record names the copy\'s computer and that computer is paused, so is never asked', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(config, JSON.stringify(paused));
    const before = readFileSync(join(setup.fake, 'ssh.log'), 'utf8').length;
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.sshLog.slice(before)).toMatch(/^pc: .* devapp-load /m);
    expect(stopped.sshLog.slice(before)).not.toMatch(/^far: /m);
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('leaves the worker and the copy alone when the copy\'s computer answers with no steady job id', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    writeFileSync(join(setup.fake, 'copy-far'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev","job":""}');
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.output).toContain('gave no steady job id');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(stopped.sshLog).not.toContain(' devapp-stop ');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(true);
  }, LIMIT);

  it.each([true, false])('leaves the worker and the copy alone when the copy\'s computer ends the look without a result (record names it: %s)', async (named) => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    if (!named) rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    // Exit 0 and no result line is no answer: it never counts as "nothing on the port".
    writeFileSync(join(setup.fake, 'silent-load-far'), '');
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(stopped.sshLog).not.toContain(' devapp-stop ');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('leaves a worker whose copy\'s computer cannot be asked, though another computer has a copy on the port', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    // A record from before records named the copy or the worker.
    const { copyJob: _copyJob, workerId: _workerId, ...legacy } = JSON.parse(readFileSync(workerRecord, 'utf8')) as Record<string, unknown>;
    writeFileSync(workerRecord, JSON.stringify(legacy));
    rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    writeFileSync(join(setup.fake, 'copy-pc'), `{"tree":"x","data":"/tmp/aio-lt-other","mode":"dev","job":"${JOB2}"}`);
    const stopped = await run(setup, ['stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was left running, as whether the copy it was made for still runs is not known');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-stop ${port} ${JOB2}$`, 'm'));
    expect(existsSync(workerRecord)).toBe(true);
  }, LIMIT);

  it('leaves a worker recorded before workers had ids even once its copy is gone, as the PC could stop a newer worker in its place', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    const { workerId: _workerId, ...legacy } = JSON.parse(readFileSync(workerRecord, 'utf8')) as Record<string, unknown>;
    writeFileSync(workerRecord, JSON.stringify(legacy));
    rmSync(join(setup.fake, 'copy-far'));
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('was made before workers had ids');
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
    expect(existsSync(workerRecord)).toBe(true);
  }, LIMIT);

  it('leaves a newer start\'s worker, and its record here, alone when it replaced the worker a stop was for', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    const first = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string };
    expect(first.workerId).toMatch(/^[0-9a-f]{32}$/);
    // A replacement copy's worker start lands after this stop read the record, and before it reaches the PC.
    writeFileSync(join(setup.fake, 'during-worker-stop'),
      `echo ${WORKER_START_ID} > "$(dirname "$0")/worker-id"\necho '${JSON.stringify({ ...first, workerId: WORKER_START_ID })}' > '${workerRecord}'\n`);
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} ${first.workerId}$`, 'm'));
    expect(stopped.output).toContain('is now another start\'s, so it was left running');
    expect(stopped.output).toContain('another start has saved a worker record');
    expect(JSON.parse(readFileSync(workerRecord, 'utf8')).workerId).toBe(WORKER_START_ID);
  }, LIMIT);

  it('worker-stop names the recorded worker, and keeps a record a newer start saved meanwhile', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    // The copy answers here, so the stop can revoke the worker's node in it (a copy that does not, but runs on its Mac, keeps the node).
    await fakeCopy(port);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    const first = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string };
    writeFileSync(join(setup.fake, 'during-worker-stop'), `echo '${JSON.stringify({ ...first, workerId: WORKER_START_ID })}' > '${workerRecord}'\n`);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} ${first.workerId}$`, 'm'));
    expect(stopped.output).toContain('another start has saved a worker record');
    expect(JSON.parse(readFileSync(workerRecord, 'utf8')).workerId).toBe(WORKER_START_ID);
  }, LIMIT);

  it('stops the earlier start\'s worker, by the id the PC names, when the PC turned later starts down before taking the port', async () => {
    const cases = [
      { starts: ['refused'], command: 'stop' }, { starts: ['cut-early'], command: 'stop' },
      { starts: ['refused', 'cut-early'], command: 'stop' }, { starts: ['refused'], command: 'worker-stop' },
    ];
    for (const { starts, command } of cases) {
      const name = `${starts.join(', ')} then ${command}`;
      const { setup, port } = await copyOnMac();
      expect((await worker(setup, port)).code).toBe(0);
      // The copy answers here, so the stop can revoke the worker's node in it (a copy that does not, but runs on its Mac, keeps the node).
      await fakeCopy(port);
      const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
      const first = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string };
      for (const scenario of starts) expect((await worker(setup, port, scenario)).code, name).toBe(1);
      // Each later start's record names its own worker and keeps the one it replaced.
      const later = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string; replaces?: unknown };
      expect(later.workerId, name).not.toBe(first.workerId);
      expect(JSON.stringify(later.replaces), name).toContain(first.workerId);
      const stopped = await run(setup, [command, '--port', String(port)]);
      expect(stopped.code, name).toBe(0);
      expect(stopped.sshLog, name).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} ${later.workerId}$[\\s\\S]*^pc: .* devapp-worker-stop ${port} ${first.workerId}$`, 'm'));
      expect(stopped.output, name).toContain('is still an earlier start\'s, as the PC has not taken the later one');
      expect(stopped.output, name).toContain('stopped and its folder removed');
      expect(existsSync(workerRecord), name).toBe(false);
    }
  }, LIMIT * 4);

  it('names a start\'s worker again when a stop that ran while it was on its way put back or removed its record', async () => {
    for (const stopDid of ['removed', 'put back']) {
      const { setup, port } = await copyOnMac();
      expect((await worker(setup, port)).code).toBe(0);
      // The copy answers here, so the stop can revoke the worker's node in it (a copy that does not, but runs on its Mac, keeps the node).
      await fakeCopy(port);
      const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
      const first = readFileSync(workerRecord, 'utf8');
      // The stop stopped the earlier worker on the PC and removed its record, or had put the earlier record back over this
      // start's, before the PC took this start.
      writeFileSync(join(setup.fake, 'during-worker-start'), `rm -f "$(dirname "$0")/worker-id"\n${stopDid === 'removed'
        ? `rm -f '${workerRecord}'\n` : `printf '%s' '${first.trim()}' > '${workerRecord}'\n`}`);
      const started = await worker(setup, port);
      expect(started.code, stopDid).toBe(0);
      const workerId = [...started.sshLog.matchAll(new RegExp(`devapp-worker-start ${port} 49791 ([0-9a-f]{32})\\b`, 'g'))].pop()?.[1];
      expect(workerId, stopDid).toMatch(/^[0-9a-f]{32}$/);
      const record = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string; replaces?: { workerId: string } };
      expect(record.workerId, stopDid).toBe(workerId);
      if (stopDid === 'put back') expect(record.replaces?.workerId).toBe((JSON.parse(first) as { workerId: string }).workerId);
      const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
      expect(stopped.code, stopDid).toBe(0);
      expect(stopped.sshLog, stopDid).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} ${workerId}$`, 'm'));
      expect(existsSync(workerRecord), stopDid).toBe(false);
    }
  }, LIMIT * 2);

  it('a stop clears the record of a start the PC turned down when it had no worker on the port', async () => {
    const { setup, port } = await copyOnMac();
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    expect((await worker(setup, port, 'refused')).code).toBe(1);
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain('there is no worker of that start here');
    expect(existsSync(workerRecord)).toBe(false);
  }, LIMIT);

  it('keeps its own record when a start the PC took fails, as whatever is on the port is now that start\'s', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    // The copy answers here, so the stop can revoke the worker's node in it (a copy that does not, but runs on its Mac, keeps the node).
    await fakeCopy(port);
    const workerRecord = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    const { workerId: firstId } = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string };
    const failed = await worker(setup, port, 'fails-unclean');
    expect(failed.code).toBe(1);
    const { workerId } = JSON.parse(readFileSync(workerRecord, 'utf8')) as { workerId: string };
    expect(workerId).not.toBe(firstId);
    expect(failed.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 ${workerId} `, 'm'));
    // The PC now holds that start's id, so a stop names it and stops whatever is on the port.
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port} ${workerId}$`, 'm'));
    expect(stopped.sshLog).not.toMatch(new RegExp(`devapp-worker-stop ${port} ${firstId}$`, 'm'));
  }, LIMIT);

  it('still stops the Mac copy when its worker cannot be confirmed gone, keeps the record and fails the stop', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['stop', '--port', String(port)], { workerScenario: 'unclean' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('could not be confirmed gone');
    expect(stopped.sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(false);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('keeps the record of the PC\'s worker when the Mac copy is still running, or its computer cannot be asked, though the port here refuses', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const record = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    const running = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(running.code).toBe(1);
    expect(running.output).toContain('(the copy is still running on the test Mac; only the connection to it from here has closed)');
    expect(existsSync(record)).toBe(true);
    // A Mac that cannot be asked does not count as the copy having gone either.
    const unasked = await run(setup, ['worker-stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(unasked.code).toBe(1);
    expect(unasked.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(existsSync(record)).toBe(true);
    // Nor does a Mac whose answer cannot be read: it says nothing about the copy.
    writeFileSync(join(setup.fake, 'load-garbled-far'), '');
    const garbled = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(garbled.code).toBe(1);
    expect(garbled.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(garbled.output).not.toContain('is not running');
    expect(existsSync(record)).toBe(true);
    // Nor one whose result line leaves out whether a copy is there.
    rmSync(join(setup.fake, 'load-garbled-far'));
    writeFileSync(join(setup.fake, 'load-partial-far'), '');
    const partial = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(partial.code).toBe(1);
    expect(partial.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(partial.output).not.toContain('is not running');
    expect(existsSync(record)).toBe(true);
  }, LIMIT);

  it('asks a paused test Mac too whether the copy still runs there, though the record of the copy here is gone', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const record = join(setup.dir, 'dev-apps', `${port}.worker.json`);
    // Paused takes no new copy; the one already running there keeps the worker's node. Only the worker record names the Mac.
    rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(config, JSON.stringify(paused));
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('(the copy is still running on the test Mac; only the connection to it from here has closed)');
    expect(stopped.sshLog).toMatch(new RegExp(`^far: .* devapp-load ${port}$`, 'm'));
    expect(existsSync(record)).toBe(true);
    // Named by that record, the paused Mac holds the stop up when it cannot be asked as well.
    const unasked = await run(setup, ['worker-stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(unasked.code).toBe(1);
    expect(unasked.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(existsSync(record)).toBe(true);
  }, LIMIT);

  it('forgets the record of a worker that is no longer there, so a later copy on that port starts clean', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'none' });
    expect(stopped.code).toBe(0);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
  }, LIMIT);

  it('keeps the record when the PC cannot reach PowerShell to stop a worker it has a mark of', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'no-powershell' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('could not be confirmed gone (PowerShell on the Windows side cannot be reached just now');
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('asks the PC nothing when a copy is stopped that never had a worker elsewhere', async () => {
    const { setup, port } = await copyOnMac();
    const stopped = await run(setup, ['stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.sshLog).not.toContain('devapp-worker-stop');
  }, LIMIT);

  it('keeps the screen reader off a copy that is on a Mac', async () => {
    const { setup, port } = await copyOnMac();
    const { code, output, sshLog } = await run(setup, ['sr-start', '--port', String(port)]);
    expect(code).toBe(1);
    expect(output).toContain('which has no Windows side');
    expect(sshLog).not.toContain('devapp-sr');
  }, LIMIT);

  it('refuses when no copy is running on that port, and never reads the token', async () => {
    const setup = setUp({}, { pc: true });
    const secretInput = tokenPipe();
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(await freePort()), '--coordinator-port', '49791'], { secretInput });
    expect(code).toBe(1);
    expect(output).toContain('start the copy with --mac or --pc first');
    expect(sshLog).not.toContain('devapp-worker-start');
    expect(secretInput.readableFlowing).toBeNull();
  }, LIMIT);

  it('refuses a token that is not piped in or is empty', async () => {
    const { setup, port } = await copyOnPc();
    const args = ['worker-start', '--port', String(port), '--coordinator-port', '49791'];
    expect((await run(setup, args, { secretInput: Object.assign(Readable.from([]), { isTTY: true }) })).code).toBe(2);
    const empty = await run(setup, args, { secretInput: Readable.from([]) });
    expect(empty.code).toBe(2);
    expect(empty.output).toContain('The pairing token pipe must contain 1 to 4096 bytes');
    expect(empty.sshLog).not.toContain('devapp-worker-start');
  }, LIMIT);

  it('says why a worker did not start, and when its clean-up could not be confirmed', async () => {
    const { setup, port } = await copyOnPc();
    const failed = await worker(setup, port, 'fails');
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('the worker did not register with the coordinator');
    expect(failed.output).not.toContain('clean-up could not be confirmed');
    const unclean = await worker(setup, port, 'fails-unclean');
    expect(unclean.code).toBe(1);
    expect(unclean.output).toContain('clean-up could not be confirmed: run worker-stop');
  }, LIMIT);

  it('asks for the clean-up itself when a start gives no answer, and says if that could not be confirmed', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const lost = await worker(setup, port, 'lost');
    expect(lost.code).toBe(1);
    expect(lost.output).toContain('What it left was removed');
    expect(lost.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 ([0-9a-f]{32})$[\\s\\S]*^pc: .* devapp-worker-stop ${port} \\1$`, 'm'));
    const unclean = await worker(setup, port, 'lost-unclean');
    expect(unclean.code).toBe(1);
    expect(unclean.output).toContain(`Its clean-up could not be confirmed: run worker-stop --port ${port}`);
  }, LIMIT);

  it('asks again for the clean-up while the far side is still undoing the cut-off start', async () => {
    const { setup, port } = await copyOnPc();
    const lost = await worker(setup, port, 'lost-busy');
    expect(lost.code).toBe(1);
    expect(lost.output).toContain('What it left was removed');
    expect(lost.sshLog.match(/devapp-worker-stop/g)).toHaveLength(2);
  }, LIMIT);

  it('stops the worker and says both its process and folder are gone', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain('stopped and its folder removed');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    const unclean = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'unclean' });
    expect(unclean.code).toBe(1);
    expect(unclean.output).toContain('could not be confirmed gone');
  }, LIMIT);

  /**
   * Stands in for the copy's debugging port: lists one page and answers Runtime.evaluate the way the copy would, saying
   * whether the revoked node is still listed (`listed`) or that the revoke was refused (`refuse`), and answering a stand-in
   * start's wait for the worker's Claude sign-in with `signIn` (by default the stand-in's placeholder account, signed in),
   * and its check of the piped pairing token with `pairing` (by default held, with an hour left), and the --tls start's
   * check that the copy lists the worker's node as connected now with `live` (by default connected). A copy that is there
   * but gives no page to ask answers its page list with `[]` from the start (`pages: 'none'`), once its check of the node
   * has been answered (`pages: 'none-after-live'`), or never answers it (`pages: 'silent'`).
   */
  async function fakeCopy(port: number, {
    listed = false, refuse = false, signIn = STAND_IN_SIGNED_IN as unknown, pairing = { held: true, expiresAt: Date.now() + 3_600_000 } as unknown,
    live = { node: { status: 'connected', platform: 'win32' } } as unknown, pages = 'one' as 'one' | 'none' | 'none-after-live' | 'silent',
    nodeLists = null as null | unknown[][],
  } = {}) {
    const expressions: string[] = [];
    const server: Server = createHttpServer((request, response) => {
      if (request.url === '/json/list' && pages === 'silent') return;
      const listsPage = pages === 'one' || (pages === 'none-after-live' && !expressions.some(expression => expression.includes('node.lastHeartbeat')));
      response.setHeader('content-type', 'application/json');
      response.end(request.url === '/json/list' ? JSON.stringify(listsPage ? [{ type: 'page', id: 'page-1', url: 'http://127.0.0.1/' }] : []) : '{}');
    });
    // Only the listed page's own debugging address is answered, as the copy does, so a wrong target is refused.
    const sockets = new WebSocketServer({ server, path: '/devtools/page/page-1' });
    /** The real expression the page would run, against `lists`: one per ask, the last one repeated, with no real waiting. */
    const readInPage = async (expression: string, lists: unknown[][]) => {
      let asked = 0;
      return runInNewContext(expression, {
        window: { electronAPI: { remoteNodeList: async () => ({ success: true, data: lists[Math.min(asked++, lists.length - 1)] }) } },
        setTimeout: (done: () => void) => done(),
      }) as Promise<unknown>;
    };
    sockets.on('connection', (socket) => {
      socket.on('message', async (data) => {
        const { id, params } = JSON.parse(String(data)) as { id: number; params: { expression: string } };
        expressions.push(params.expression);
        const value = nodeLists && params.expression.includes('capabilities.claudeLinearRun') ? await readInPage(params.expression, nodeLists)
          : params.expression.includes('capabilities.signIns') ? signIn
          : params.expression.includes('remoteNodeListPairings') ? pairing
          : params.expression.includes('node.lastHeartbeat') ? live
          : refuse ? { error: 'the copy refused the revoke' } : { listed };
        socket.send(JSON.stringify({ id, result: { result: { type: 'object', value } } }));
      });
    });
    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
    teardown.push(() => new Promise<void>((resolve) => { sockets.close(); server.closeAllConnections(); server.close(() => resolve()); }));
    return expressions;
  }
  const teardown: (() => Promise<void>)[] = [];
  afterEach(async () => { await Promise.all(teardown.splice(0).map(close => close())); });

  it('revokes the stopped worker\'s node in the copy, so the copy no longer lists it', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain(`remoteNodeRevokeNode("${WORKER_ID}")`);
    expect(expressions[0]).toContain('remoteNodeList()');
    expect(stopped.output).toContain(`the worker's node ${WORKER_ID} was revoked in the copy and is no longer listed`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ status: 'stopped', nodeId: WORKER_ID, nodeRevoked: true });
  }, LIMIT);

  it('fails the stop when the copy answers but the node is still listed or the revoke was refused', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port, { listed: true });
    const listed = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(listed.code).toBe(1);
    expect(listed.output).toContain('could not be revoked in the copy (the node is still listed)');
    expect(listed.output).toContain(`remoteNodeRevokeNode('${WORKER_ID}')`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(listed.output)![1]!)).toMatchObject({ nodeRevoked: false });
  }, LIMIT);

  it('fails the stop when the revoke is refused by the copy', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port, { refuse: true });
    const refused = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('(the copy refused the revoke)');
  }, LIMIT);

  it('does not fail the stop for a copy that has gone: there is no record left to revoke', async () => {
    const { setup, port } = await copyOnPc();
    // The copy stopped on the PC (its time limit), and the tunnel here closed with it.
    rmSync(join(setup.fake, 'copy-pc'));
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain('does not answer and is not running, so there is no record of the worker');
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-load ${port}$`, 'm'));
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ nodeRevoked: false });
    // A paused test Mac that cannot be reached, though no record names it, holds the stop up: it may only have lost its link,
    // and the copy can still be running there.
    const config = join(setup.dir, 'config.json');
    const paused = JSON.parse(readFileSync(config, 'utf8'));
    paused.moreMachines[0].paused = true;
    writeFileSync(config, JSON.stringify(paused));
    const offline = await run(setup, ['worker-stop', '--port', String(port)], { scenario: 'unreachable-far' });
    expect(offline.code).toBe(1);
    expect(offline.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(offline.output).not.toContain('is not running');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(offline.output)![1]!)).toMatchObject({ nodeRevoked: false });
    // One that is on but whose answer leaves out whether a copy is there says nothing about the copy, paused or not.
    writeFileSync(join(setup.fake, 'load-partial-far'), '');
    const partial = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(partial.code).toBe(1);
    expect(partial.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(partial.output).not.toContain('is not running');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(partial.output)![1]!)).toMatchObject({ nodeRevoked: false });
    // Nor does one that is on but whose command failed: ssh connected and the far command exited 1, with no answer.
    rmSync(join(setup.fake, 'load-partial-far'));
    writeFileSync(join(setup.fake, 'load-fails-far'), '');
    const failed = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('(the test Mac could not be asked whether the copy is still running)');
    expect(failed.output).not.toContain('is not running');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(failed.output)![1]!)).toMatchObject({ nodeRevoked: false });
  }, LIMIT);

  it('fails the stop when only the connection here has closed: the copy still running on its computer keeps the node', async () => {
    const { setup, port } = await copyOnPc();
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain(`the worker's node ${WORKER_ID} could not be revoked in the copy (the copy is still running on the Windows PC; only the connection to it from here has closed)`);
    expect(stopped.output).not.toContain('no record of the worker');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ nodeRevoked: false });
  }, LIMIT);

  it('fails the stop when the record here is gone but the copy still runs on its computer, which keeps the node', async () => {
    const { setup, port } = await copyOnPc();
    // The record here was removed (by hand, or a start cut off before writing it) and the tunnel with it.
    rmSync(join(setup.dir, 'dev-apps', `${port}.json`));
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain(`the worker's node ${WORKER_ID} could not be revoked in the copy (the copy is still running on the Windows PC; only the connection to it from here has closed)`);
    expect(stopped.output).not.toContain('no record of the worker');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ nodeRevoked: false });
  }, LIMIT);

  it('fails the stop when the copy answers but gives no page to revoke from, or does not answer in time: only a refused port means it has gone', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port, { pages: 'none' });
    const empty = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(empty.code).toBe(1);
    expect(expressions).toHaveLength(0);
    expect(empty.output).toContain(`the worker's node ${WORKER_ID} could not be revoked in the copy (the copy lists no page to ask)`);
    expect(empty.output).not.toContain('no record of the worker');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(empty.output)![1]!)).toMatchObject({ nodeRevoked: false });
    const other = await copyOnPc();
    await fakeCopy(other.port, { pages: 'silent' });
    const silent = await run(other.setup, ['worker-stop', '--port', String(other.port)]);
    expect(silent.code).toBe(1);
    expect(silent.output).toContain('could not be revoked in the copy (the copy did not answer in time)');
  }, LIMIT);

  it('revokes the node of a worker whose start failed after it had signed in', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const failed = await worker(setup, port, 'fails');
    expect(failed.code).toBe(1);
    expect(expressions).toHaveLength(1);
    expect(failed.output).toContain('was revoked in the copy');
  }, LIMIT);

  it('revokes the node of an earlier worker the start ended to make its own, so the copy does not keep listing it', async () => {
    const REPLACED_ID = '99999999-8888-4777-8666-555555555555';
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const started = await worker(setup, port, 'replaced');
    expect(started.code).toBe(0);
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain(`remoteNodeRevokeNode("${REPLACED_ID}")`);
    expect(started.output).toContain(`the worker's node ${REPLACED_ID} was revoked in the copy and is no longer listed`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(started.output)![1]!)).toMatchObject({ nodeId: WORKER_ID, replacedNodeIds: [REPLACED_ID], replacedNodeRevoked: true });
    // A start that replaced nothing revokes nothing and names no replaced node.
    const plain = await copyOnPc();
    const none = await fakeCopy(plain.port);
    const fresh = await worker(plain.setup, plain.port);
    expect(fresh.code).toBe(0);
    expect(none).toHaveLength(0);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(fresh.output)![1]!)).not.toHaveProperty('replacedNodeIds');
    // A revoke the copy did not carry out is not called done.
    const kept = await copyOnPc();
    await fakeCopy(kept.port, { listed: true });
    const unrevoked = await worker(kept.setup, kept.port, 'replaced');
    // The new worker is kept, but the start fails, says so and names the command that removes the earlier node.
    expect(unrevoked.code).toBe(1);
    expect(unrevoked.output).toContain(`the worker's node ${REPLACED_ID} could not be revoked in the copy (the node is still listed)`);
    expect(unrevoked.output).toContain(`the new worker (node ${WORKER_ID}) is running, but the earlier worker's node ${REPLACED_ID} is still listed in the copy`);
    expect(unrevoked.output).toContain(`electronAPI.remoteNodeRevokeNode('${REPLACED_ID}')`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(unrevoked.output)![1]!)).toMatchObject({ nodeId: WORKER_ID, replacedNodeIds: [REPLACED_ID], replacedNodeRevoked: false });
    // A start that failed after ending the earlier worker revokes both nodes.
    const failing = await copyOnPc();
    const both = await fakeCopy(failing.port);
    const failed = await worker(failing.setup, failing.port, 'fails-replaced');
    expect(failed.code).toBe(1);
    expect(both.map(expression => /remoteNodeRevokeNode\("([^"]+)"\)/.exec(expression)?.[1])).toEqual([REPLACED_ID, WORKER_ID]);
  }, LIMIT);

  it('revokes the node of a start the far side cut off, and says when the real workers\' registrations changed while it ran', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const cut = await worker(setup, port, 'cut-relay-changed');
    expect(cut.code).toBe(1);
    expect(expressions).toHaveLength(1);
    expect(cut.output).toContain('was revoked in the copy');
    expect(cut.output).toContain('(the real workers\' browser registrations changed while it ran)');
  }, LIMIT);

  it('revokes an earlier worker\'s node that the far stop names, as after a start cut off before its answer arrived', async () => {
    const REPLACED_ID = '99999999-8888-4777-8666-555555555555';
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'stop-replaced' });
    expect(stopped.code).toBe(0);
    expect(expressions.map(expression => /remoteNodeRevokeNode\("([^"]+)"\)/.exec(expression)?.[1])).toEqual([WORKER_ID, REPLACED_ID]);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ nodeId: WORKER_ID, nodeRevoked: true, replacedNodeIds: [REPLACED_ID], replacedNodeRevoked: true });
    // One the copy still lists is not a clean stop, and the command that removes it is printed.
    const kept = await copyOnPc();
    await fakeCopy(kept.port, { listed: true });
    const listed = await run(kept.setup, ['worker-stop', '--port', String(kept.port)], { workerScenario: 'stop-replaced' });
    expect(listed.code).toBe(1);
    expect(listed.output).toContain(`electronAPI.remoteNodeRevokeNode('${REPLACED_ID}')`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(listed.output)![1]!)).toMatchObject({ replacedNodeIds: [REPLACED_ID], replacedNodeRevoked: false });
    // A start whose answer never arrived is undone by a stop, which revokes the earlier worker's node it names too.
    const lost = await copyOnPc();
    const both = await fakeCopy(lost.port);
    const started = await worker(lost.setup, lost.port, 'lost-replaced');
    expect(started.code).toBe(1);
    expect(started.output).toContain('What it left was removed.');
    expect(both.map(expression => /remoteNodeRevokeNode\("([^"]+)"\)/.exec(expression)?.[1])).toEqual([WORKER_ID, REPLACED_ID]);
    // Every earlier node the stop names is revoked, not only one.
    const SECOND_ID = '77777777-6666-4555-8444-333333333333';
    const two = await copyOnPc();
    const all = await fakeCopy(two.port);
    const stoppedTwo = await run(two.setup, ['worker-stop', '--port', String(two.port)], { workerScenario: 'stop-replaced-two' });
    expect(stoppedTwo.code).toBe(0);
    expect(all.map(expression => /remoteNodeRevokeNode\("([^"]+)"\)/.exec(expression)?.[1])).toEqual([WORKER_ID, REPLACED_ID, SECOND_ID]);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stoppedTwo.output)![1]!)).toMatchObject({ replacedNodeIds: [REPLACED_ID, SECOND_ID], replacedNodeRevoked: true });
  }, LIMIT);

  it('still stops a worker whose copy has gone, on the PC', async () => {
    const setup = setUp({}, { pc: true });
    const { code, sshLog } = await run(setup, ['worker-stop', '--port', String(await freePort())]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(/^pc: .* devapp-worker-stop /m);
    expect(sshLog).not.toMatch(/^far: .* devapp-worker-stop /m);
  }, LIMIT);
});

describe('dev-app screen reader', () => {
  const WINDOWS_COPY = '{"tree":"x","data":"/tmp/aio-lt-win","mode":"windows"}';
  /** A --windows copy on the PC, as the fake machines report one. */
  const windowsCopy = (setup: Setup) => writeFileSync(join(setup.fake, 'copy-pc'), WINDOWS_COPY);
  const receiptOf = (output: string) => JSON.parse(/^AIO_DEV_APP_SR_RECEIPT (.*)$/m.exec(output)![1]) as Record<string, unknown>;

  it('takes --after only for sr-log, and a port for each', () => {
    expect(parse(['sr-log', '--port', '9444', '--after', '12']).options).toMatchObject({ after: 12 });
    expect(parse(['sr-log', '--port', '9444']).options.after).toBe(0);
    expect(() => parse(['sr-log', '--port', '9444', '--after', '-1'])).toThrow(/number of speech lines/);
    expect(() => parse(['sr-log', '--port', '9444', '--after', 'x'])).toThrow(/number of speech lines/);
    expect(() => parse(['sr-start', '--port', '9444', '--after', '1'])).toThrow(/doesn't take --after/);
    for (const action of ['sr-start', 'sr-focus', 'sr-log', 'sr-stop']) expect(() => parse([action])).toThrow(/--port takes the debugging port/);
    expect(() => parse(['sr-start', '--port', '9444', '--windows'])).toThrow(/doesn't take --windows/);
  });

  it('starts NVDA on the PC for a Windows copy and reports a receipt saying whether the copy\'s window is in front', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['sr-start', '--port', String(port)]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-sr start ${port}$`, 'm'));
    expect(sshLog).not.toMatch(/^far: .* devapp-sr /m);
    expect(output).toContain('NVDA 9.9 is running on the Windows PC');
    expect(output).toContain('The copy\'s window is in front');
    expect(receiptOf(output)).toMatchObject({ computer: 'windows-pc', port, action: 'start', version: '9.9', pid: 42, windowInFront: true });
  }, LIMIT);

  it('says nothing is kept until the window is in front, and brings it there on sr-focus', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const behind = await run(setup, ['sr-start', '--port', String(await freePort())], { srScenario: 'behind' });
    expect(behind.code).toBe(0);
    expect(behind.output).toContain('could not be brought to the front: nothing it says is kept until it is (run sr-focus)');
    expect(receiptOf(behind.output)).toMatchObject({ windowInFront: false });
    const port = await freePort();
    const focused = await run(setup, ['sr-focus', '--port', String(port)]);
    expect(focused.code).toBe(0);
    expect(focused.sshLog).toMatch(new RegExp(`^pc: .* devapp-sr focus ${port}$`, 'm'));
    expect(focused.output).toContain('window on the Windows PC is in front');
    const failed = await run(setup, ['sr-focus', '--port', String(port)], { srScenario: 'behind' });
    expect(failed.code).toBe(1);
  }, LIMIT);

  it('fails, saying why, when the far side refuses or cannot start it, and says to run sr-stop for what is left', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const refused = await run(setup, ['sr-start', '--port', String(await freePort())], { srScenario: 'refused' });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('was refused: an NVDA is already running on this computer and was left alone');
    expect(receiptOf(refused.output)).toMatchObject({ status: 'refused' });
    const failed = await run(setup, ['sr-start', '--port', String(await freePort())], { srScenario: 'failed-unclean' });
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('did not start: the downloaded file SHA-256 differs (its clean-up could not be confirmed: run sr-stop)');
  }, LIMIT);

  it('refuses a copy that is on a Mac, and a port with no copy, sending nothing', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-far'), WINDOWS_COPY);
    const onMac = await run(setup, ['sr-start', '--port', String(await freePort())]);
    expect(onMac.code).toBe(1);
    expect(onMac.output).toContain('which has no Windows side');
    expect(onMac.sshLog).not.toContain('devapp-sr');
    rmSync(join(setup.fake, 'copy-far'));
    const none = await run(setup, ['sr-start', '--port', String(await freePort())]);
    expect(none.code).toBe(1);
    expect(none.output).toContain('start the copy with --pc first');
    expect(none.sshLog).not.toContain('devapp-sr');
  }, LIMIT);

  it('prints what was spoken while the copy was in front, one line each, how much was withheld, and where to read on from', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['sr-log', '--port', String(port), '--after', '1']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-sr log ${port} 1$`, 'm'));
    expect(output).toContain('10:00:01.250 Steer button\n10:00:02.500 Send this message now\n');
    expect(output).toContain('3 spoken lines so far while the copy was in front (2 shown); read on with --after 3. 4 more were withheld, spoken while another window was in front. NVDA is still running.');
  }, LIMIT);

  it('fails when no screen reader has been started for the copy', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const { code, output } = await run(setup, ['sr-log', '--port', String(await freePort())], { srScenario: 'none' });
    expect(code).toBe(1);
    expect(output).toContain('no screen reader has been started for this copy');
  }, LIMIT);

  it('stops it and says each part happened; a part that did not happen fails the stop', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const port = await freePort();
    const clean = await run(setup, ['sr-stop', '--port', String(port)]);
    expect(clean.code).toBe(0);
    expect(clean.output).toContain(`NVDA for port ${port} is stopped and its folder removed.`);
    expect(receiptOf(clean.output)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    const stuck = await run(setup, ['sr-stop', '--port', String(port)], { srScenario: 'unclean' });
    expect(stuck.code).toBe(1);
    expect(stuck.output).toContain('could not be confirmed gone (process gone: false, folder gone: false).');
    const flag = await run(setup, ['sr-stop', '--port', String(port)], { srScenario: 'flag' });
    expect(flag.code).toBe(1);
    expect(flag.output).toContain('system screen-reader flag could not be put back');
  }, LIMIT);

  it('counts a stop done when only the copy\'s own window still holds helper files, and names another program that does', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const port = await freePort();
    const deferred = await run(setup, ['sr-stop', '--port', String(port)], { srScenario: 'deferred' });
    expect(deferred.code).toBe(0);
    expect(deferred.output).toContain('everything it heard is deleted. Two of its helper files remain only because electron (45368), the copy\'s own window, still has them loaded; they go when the copy stops');
    const held = await run(setup, ['sr-stop', '--port', String(port)], { srScenario: 'held' });
    expect(held.code).toBe(1);
    expect(held.output).toContain('because chrome (61820) still has its helper files loaded (run sr-stop again later, or close it)');
  }, LIMIT);

  it('can stop one whose copy has gone, asking the PC', async () => {
    const setup = setUp({}, { pc: true });
    const { code, output, sshLog } = await run(setup, ['sr-stop', '--port', String(await freePort())], { srScenario: 'none' });
    expect(code).toBe(0);
    expect(output).toContain('there was no screen reader to stop');
    expect(sshLog).toMatch(/^pc: .* devapp-sr stop \d+$/m);
  }, LIMIT);

  it('reports a computer that cannot be reached or does not answer', async () => {
    const setup = setUp({}, { pc: true });
    windowsCopy(setup);
    const port = await freePort();
    const silent = await run(setup, ['sr-start', '--port', String(port)], { srScenario: 'lost' });
    expect(silent.code).toBe(1);
    expect(silent.output).toContain(`gave no answer to sr-start. Run sr-stop --port ${port} to remove anything it left.`);
    const away = await run(setup, ['sr-log', '--port', String(port)], { scenario: 'unreachable-pc' });
    expect(away.code).toBe(1);
  }, LIMIT);
});

describe('dev-app start --fake-key', () => {
  const owned = ['start', '--port', '9877', '--data', '/tmp/aio-lt-owned'];

  it('names which provider key to fake, sorted and without repeats, and takes nothing else', () => {
    expect(parse(owned).options.fakeKeys).toEqual([]);
    expect(parse([...owned, '--fake-key', 'openai', '--fake-key', 'anthropic', '--fake-key', 'openai']).options.fakeKeys).toEqual(['anthropic', 'openai']);
    for (const value of ['ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY=fake-x', 'sk-ant-api03-not-real', 'google', '']) {
      expect(() => parse([...owned, '--fake-key', value]), value).toThrow(/--fake-key takes anthropic or openai/);
    }
    expect(() => parse([...owned, '--fake-key'])).toThrow(/--fake-key takes/);
    expect(() => parse([...owned, '--env', 'ANTHROPIC_API_KEY=fake-x'])).toThrow(/doesn't take --env/);
  });

  it('is only for a development copy started, never a signed package, the Windows desktop or another action', () => {
    expect(() => parse([...owned, '--packaged', '--fake-key', 'anthropic'])).toThrow(/development copy/);
    expect(() => parse([...owned, '--windows', '--fake-key', 'anthropic'])).toThrow(/development copy/);
    for (const action of ['stop', 'worker-start', 'extend']) {
      expect(() => parse([action, '--port', '9877', '--fake-key', 'anthropic'])).toThrow(/doesn't take --fake-key|needs/);
    }
    expect(parse([...owned, '--mac', '--fake-key', 'openai']).options).toMatchObject({ macOnly: true, fakeKeys: ['openai'] });
  });

  it('sends the far script only the names, records them in the receipt and the state, and never shows a value', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--fake-key', 'openai', '--fake-key', 'anthropic']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 anthropic,openai none none$/m);
    const receipt = JSON.parse(output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!.slice('AIO_DEV_APP_RECEIPT '.length));
    expect(receipt.fakeKeys).toEqual(['anthropic', 'openai']);
    expect(JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')).fakeKeys).toEqual(['anthropic', 'openai']);
    expect(`${output}\n${sshLog}\n${readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')}`).not.toMatch(/API_KEY|sk-/);
  }, LIMIT);

  it('joins a copy started with the same fake keys and replaces one started with others, without touching the copy otherwise', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = (...keys: string[]) => ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...keys.flatMap(key => ['--fake-key', key])];
    const stops = (log: string) => (log.match(/ devapp-stop /g) ?? []).length;
    expect((await run(setup, argv('anthropic'))).code).toBe(0);
    // A busy computer's copy is only stopped when this start would not join it (devapp-start decides the rest).
    setLoad(setup, 'far', LOADED);
    const same = await run(setup, argv('anthropic'));
    expect(same.code).toBe(0);
    expect(stops(same.sshLog)).toBe(0);
    const other = await run(setup, argv('openai'));
    expect(other.output).toContain("stopping this test's older copy on the test Mac, which is busy");
    expect(stops(other.sshLog)).toBeGreaterThan(0);
  }, LIMIT);

  it('treats a recorded copy with no fake-key field as having none', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    const copyFile = join(setup.fake, 'copy-far');
    const { fakeKeys: _dropped, ...older } = JSON.parse(readFileSync(copyFile, 'utf8'));
    writeFileSync(copyFile, JSON.stringify(older));
    setLoad(setup, 'far', LOADED);
    const again = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
    expect(again.code).toBe(0);
    expect(again.sshLog).not.toMatch(/ devapp-stop /);
  }, LIMIT);
});

describe('dev-app start --claude-sign-in', () => {
  const owned = ['start', '--port', '9877', '--data', '/tmp/aio-lt-owned'];
  const signIns = (...names: string[]) => names.flatMap(name => ['--claude-sign-in', name]);

  it('takes one or two folder names, sorted and without repeats, and never a path or an address', () => {
    expect(parse(owned).options.claudeSignIns).toEqual([]);
    expect(parse([...owned, ...signIns('work-1a2b', 'home-3c4d', 'work-1a2b')]).options.claudeSignIns).toEqual(['home-3c4d', 'work-1a2b']);
    for (const value of ['../work', '/Users/me/work', 'work,home', 'Work', 'me@example.test', 'a'.repeat(54), 'x;id', '']) {
      expect(() => parse([...owned, '--claude-sign-in', value]), value).toThrow(/name of one Claude sign-in folder/);
    }
    expect(() => parse([...owned, '--claude-sign-in'])).toThrow(/name of one Claude sign-in folder/);
    expect(() => parse([...owned, ...signIns('one', 'two', 'three')])).toThrow(/at most 2 folders/);
  });

  it('is only for a development copy on the test Mac, and implies --mac', () => {
    expect(parse([...owned, ...signIns('work')]).options.macOnly).toBe(true);
    const queue = ['start', '--port', '9877', '--queue-computer', 'pc', '--queue-run', 'example-run'];
    for (const argv of [[...owned, '--packaged'], [...owned, '--windows'], [...owned, '--pc'], queue]) {
      expect(() => parse([...argv, ...signIns('work')]), argv.join(' ')).toThrow(/development copy on the test Mac/);
    }
    // Each is otherwise complete, so only the sign-in folder can be what is refused.
    for (const argv of [['stop'], ['worker-start', '--coordinator-port', '5000'], ['extend', '--hours', '1']]) {
      expect(() => parse([...argv, '--port', '9877', ...signIns('work')]), argv[0]).toThrow(/doesn't take --claude-sign-in/);
    }
  });

  it('sends the far script only the folder names, and records them in the receipt and the state', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work-1a2b', 'home-3c4d')]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 none none none home-3c4d,work-1a2b$/m);
    const receipt = JSON.parse(output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!.slice('AIO_DEV_APP_RECEIPT '.length));
    expect(receipt.claudeSignIns).toEqual(['home-3c4d', 'work-1a2b']);
    expect(JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')).claudeSignIns).toEqual(['home-3c4d', 'work-1a2b']);
  }, LIMIT);

  it('waits for the test Mac rather than sending the check to this Mac, which has none of these folders', async () => {
    const setup = setUp({}, { pc: true });
    setLoad(setup, 'far', LOADED, QUIET);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', ...signIns('work')]);
    expect(code).toBe(0);
    expect(output).toContain('waiting for a remote computer that can run this copy');
    expect(output).not.toContain('Start Harness on this Mac');
    expect(sshLog).not.toMatch(/^pc: .* devapp-start /m);
  }, LIMIT);

  it('joins a copy started with the same folders, and is refused by one started with others or none, stopping nothing', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = (...names: string[]) => ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--mac', ...signIns(...names)];
    const stops = (log: string) => (log.match(/ devapp-stop /g) ?? []).length;
    expect((await run(setup, argv())).code).toBe(0);
    const unchanged = readFileSync(join(setup.fake, 'copy-far'), 'utf8');
    // Busy or not, the test Mac is asked at once: it refuses rather than stop its copy before a new one has built.
    for (const load of [LOADED, QUIET]) {
      setLoad(setup, 'far', load);
      const added = await run(setup, argv('work'));
      expect(added.code).toBe(1);
      expect(added.output).not.toContain('waiting for');
      expect(added.output).toContain('the test Mac refused the start: this data folder already has a copy here, which a start with sign-in folders never replaces');
      expect(added.output).toContain('Nothing was stopped or started');
      expect(stops(added.sshLog)).toBe(0);
      expect(added.sshLog).toMatch(new RegExp(`^far: .* devapp-start ${port} [0-9a-f]+ dev 0 none none none work$`, 'm'));
      expect(readFileSync(join(setup.fake, 'copy-far'), 'utf8')).toBe(unchanged);
    }
    rmSync(join(setup.fake, 'copy-far'));
    expect((await run(setup, argv('work'))).code).toBe(0);
    setLoad(setup, 'far', LOADED);
    const same = await run(setup, argv('work'));
    expect(same.code).toBe(0);
    expect(same.output).toContain('Harness is running on the test Mac');
    expect(stops(same.sshLog)).toBe(0);
  }, LIMIT);

  it('tells a copy started with a folder named none from one started with no folders', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = (...names: string[]) => ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--mac', ...signIns(...names)];
    const stops = (log: string) => (log.match(/ devapp-stop /g) ?? []).length;
    const first = await run(setup, argv('none'));
    expect(first.code).toBe(0);
    expect(readFileSync(join(setup.fake, 'copy-far'), 'utf8')).toContain('"claudeSignIns":"none"');
    // The far script reports the names as a string; `none` there is a folder, not the absence of one.
    setLoad(setup, 'far', LOADED);
    const same = await run(setup, argv('none'));
    expect(same.code).toBe(0);
    expect(same.output).not.toContain("stopping this test's older copy");
    expect(stops(same.sshLog)).toBe(stops(first.sshLog));
    const without = await run(setup, argv());
    expect(without.output).toContain("stopping this test's older copy on the test Mac, which is busy");
    expect(stops(without.sshLog)).toBeGreaterThan(stops(same.sshLog));
  }, LIMIT);

  it.each([
    ['busy test Mac', 'far', LOADED],
    ['PC, whose copy a test Mac start would stop first', 'pc', QUIET],
  ])('leaves this test\'s copy on a %s running when the folder name is wrong', async (_label, host, load) => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    writeFileSync(join(setup.fake, `copy-${host}`), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 }));
    writeFileSync(join(setup.fake, 'sign-ins-far'), 'home-3c4d work-1a2b');
    setLoad(setup, host, load);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('wrok-1a2b')]);
    expect(code).toBe(1);
    expect(output).toContain('the test Mac has home-3c4d work-1a2b');
    expect(output).toContain('Nothing was stopped or started');
    expect(sshLog).not.toMatch(/ devapp-stop | devapp-start /);
  }, LIMIT);

  it('leaves this test\'s copy elsewhere running while it waits for a busy test Mac, so a folder that goes meanwhile stops nothing', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    // One on the PC, which this start can't use.
    writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 }));
    writeFileSync(join(setup.fake, 'sign-ins-far'), 'home-3c4d work-1a2b');
    setLoad(setup, 'far', LOADED);
    // Asked first, the test Mac has the folder; it is gone by the time the start looks again after waiting.
    writeFileSync(join(setup.fake, 'after-look-far'), `echo home-3c4d > ${JSON.stringify(join(setup.fake, 'sign-ins-far'))}\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work-1a2b')]);
    expect(code).toBe(1);
    expect(output).toContain('waiting for a remote computer that can run this copy');
    expect(output).toContain('no computer has a Claude sign-in folder of each name given: the test Mac has home-3c4d. Nothing was stopped or started.');
    expect(sshLog).not.toMatch(/ devapp-stop | devapp-start /);
    expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(true);
  }, LIMIT);

  it('leaves this test\'s copy on another computer running when the test Mac refuses the start, and stops it once one starts', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 }));
    const argv = ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work')];
    const refused = await run(setup, argv, { scenario: 'refused' });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('the test Mac refused the start: this computer has no Claude sign-in folder of that name');
    expect(refused.output).toContain('Nothing was stopped or started');
    expect(refused.sshLog).not.toMatch(/ devapp-stop /);
    expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(true);
    const started = await run(setup, argv);
    expect(started.code).toBe(0);
    expect(started.sshLog.indexOf(' devapp-start ')).toBeLessThan(started.sshLog.search(new RegExp(`^pc: .* devapp-stop ${port} ${JOB2}$`, 'm')));
    expect(existsSync(join(setup.fake, 'copy-pc'))).toBe(false);
  }, LIMIT);

  it('keeps this test\'s earlier copy elsewhere, and its tunnel here, when the test Mac refuses, and stops it once the new one is ready', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--pc'])).code).toBe(0);
    // A stand-in for the tunnel: it holds the port here for as long as the PC copy lives, as a real one does.
    for (const pid of tunnels) process.kill(pid);
    tunnels.clear();
    const copyPc = join(setup.fake, 'copy-pc');
    const holder = spawn(process.execPath, ['-e', `const fs = require('fs');
      require('net').createServer().listen(${port}, '127.0.0.1', () => console.log('held'));
      setInterval(() => { if (!fs.existsSync(${JSON.stringify(copyPc)})) process.exit(0); }, 100);`]);
    try {
      await new Promise(resolve => holder.stdout!.once('data', resolve));
      const record = join(setup.dir, 'dev-apps', `${port}.json`);
      writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), tunnelPid: holder.pid }));
      const argv = ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work')];
      const before = readFileSync(join(setup.fake, 'ssh.log'), 'utf8').length;
      const refused = await run(setup, argv, { scenario: 'refused' });
      expect(refused.code).toBe(1);
      expect(refused.output).toContain('the test Mac refused the start');
      expect(refused.output).toContain('Nothing was stopped or started');
      expect(refused.sshLog.slice(before)).toMatch(/^far: .* devapp-start /m);
      expect(refused.sshLog.slice(before)).not.toMatch(/ devapp-stop /);
      expect(existsSync(copyPc)).toBe(true);
      expect(holder.exitCode).toBeNull();
      const between = refused.sshLog.length;
      const started = await run(setup, argv);
      expect(started.code).toBe(0);
      const log = started.sshLog.slice(between);
      expect(log.search(/^far: .* devapp-start /m)).toBeLessThan(log.search(new RegExp(`^pc: .* devapp-stop ${port} ${JOB}$`, 'm')));
      expect(log.match(/^pc: .* devapp-stop /gm)).toHaveLength(1);
      expect(started.output).toContain('Harness is running on the test Mac');
      expect(existsSync(copyPc)).toBe(false);
      expect(holder.exitCode).toBe(0);
    } finally {
      holder.kill();
    }
  }, LIMIT);

  it.each([
    ['with sign-in folders', ['--claude-sign-in', 'work']],
    ['without them', ['--mac']],
  ])('stops nothing of another data folder\'s copy from this checkout whose tunnel here holds the port, %s', async (_label, extra) => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-first', '--pc'])).code).toBe(0);
    // A stand-in for the first test's tunnel: it holds the port here for as long as its PC copy lives, as a real one does.
    for (const pid of tunnels) process.kill(pid);
    tunnels.clear();
    const copyPc = join(setup.fake, 'copy-pc');
    const holder = spawn(process.execPath, ['-e', `const fs = require('fs');
      require('net').createServer().listen(${port}, '127.0.0.1', () => console.log('held'));
      setInterval(() => { if (!fs.existsSync(${JSON.stringify(copyPc)})) process.exit(0); }, 100);`]);
    try {
      await new Promise(resolve => holder.stdout!.once('data', resolve));
      const record = join(setup.dir, 'dev-apps', `${port}.json`);
      writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), tunnelPid: holder.pid }));
      const before = readFileSync(join(setup.fake, 'ssh.log'), 'utf8').length;
      const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-second', ...extra]);
      expect(code).toBe(1);
      expect(output).toContain(`port ${port} is in use on this Mac`);
      expect(sshLog.slice(before)).not.toMatch(/ devapp-stop | devapp-start /);
      expect(existsSync(copyPc)).toBe(true);
      expect(holder.exitCode).toBeNull();
    } finally {
      holder.kill();
    }
  }, LIMIT);

  it('leaves the other computer\'s port alone when another test\'s copy took it while the test Mac built', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const copyPc = join(setup.fake, 'copy-pc');
    writeFileSync(copyPc, JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 }));
    // The other test's copy has its own job id, so the PC answers a stop of this test's job by leaving it alone.
    const other = JSON.stringify({ tree: 'other', data: '/tmp/aio-lt-other', mode: 'dev', job: '1'.repeat(32) });
    writeFileSync(join(setup.fake, 'during-start-far'), `printf '%s' ${JSON.stringify(other)} > ${JSON.stringify(copyPc)}; touch ${JSON.stringify(join(setup.fake, 'stop-left'))}\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work')]);
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the test Mac');
    // by the job id seen before the test Mac built, never by port or data folder alone
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-stop ${port} ${JOB2}$`, 'm'));
    expect(output).toContain(`left the copy on port ${port} alone: it is not the one this stop was for`);
    expect(readFileSync(copyPc, 'utf8')).toBe(other);
  }, LIMIT);

  it('fails, stopping nothing elsewhere and giving no receipt, when another test\'s copy replaced its own on the test Mac while it built', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const copyPc = join(setup.fake, 'copy-pc');
    const earlier = JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 });
    writeFileSync(copyPc, earlier);
    // While the test Mac builds, another data folder's ready copy, with no sign-in folders, takes the port there.
    const copyFar = join(setup.fake, 'copy-far');
    const other = JSON.stringify({ tree: 'other', data: '/tmp/aio-lt-other', mode: 'dev', job: '1'.repeat(32) });
    writeFileSync(join(setup.fake, 'during-start-far'), `printf '%s' ${JSON.stringify(other)} > ${JSON.stringify(copyFar)}\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work')], { scenario: 'replaced' });
    expect(code).toBe(1);
    expect(output).toContain('Harness did not start on the test Mac: another start replaced this copy while it started');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(output).not.toContain('Harness is running');
    // The earlier copy elsewhere waits for this start's own ready line, which never came, so it is still running.
    expect(sshLog).not.toMatch(/^pc: .* devapp-stop /m);
    expect(readFileSync(copyPc, 'utf8')).toBe(earlier);
    // The failed copy's clean-up names its job id, so the copy that took the port is left alone.
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port} ${JOB}$`, 'm'));
    expect(output).toContain(`left the copy on port ${port} alone: it is not the one this stop was for`);
    expect(readFileSync(copyFar, 'utf8')).toBe(other);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  it('stops nothing while the test Mac cannot say which folders it has, and starts once it can', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev', job: JOB2 }));
    writeFileSync(join(setup.fake, 'ask-fails-far'), '');
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...signIns('work')]);
    expect(code).toBe(0);
    expect(output).toContain('the test Mac could not be asked which sign-in folders it has');
    // The other computer's copy goes only after the test Mac has answered.
    expect(sshLog.indexOf(' devapp-stop ')).toBeGreaterThan(sshLog.lastIndexOf(' devapp-sign-ins '));
  }, LIMIT);

  it('cleans nothing up when the far script itself turns the start away, as it has changed nothing', async () => {
    const setup = setUp();
    const argv = ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', ...signIns('work')];
    const { code, output, sshLog } = await run(setup, argv, { scenario: 'refused' });
    expect(code).toBe(1);
    expect(output).toContain('Nothing was stopped or started');
    expect(sshLog).toMatch(/ devapp-start /);
    expect(sshLog).not.toMatch(/ devapp-stop /);
  }, LIMIT);
});

describe('dev-app start --codex-pin', () => {
  const owned = ['start', '--port', '9877', '--data', '/tmp/aio-lt-owned'];

  it('takes one version of three plain numbers and nothing else', () => {
    expect(parse(owned).options.codexPin).toBeNull();
    expect(parse([...owned, '--codex-pin', '0.177.4']).options.codexPin).toBe('0.177.4');
    for (const value of ['latest', '0.177', '0.177.4-beta.1', '^0.177.4', '0.177.4 ', '0.177.4;id', '../0.177.4', '']) {
      expect(() => parse([...owned, '--codex-pin', value]), value).toThrow(/--codex-pin takes one version of three plain numbers/);
    }
    expect(() => parse([...owned, '--codex-pin'])).toThrow(/--codex-pin takes/);
  });

  it('is only for a development copy started, never a signed package, the Windows desktop or another action', () => {
    expect(() => parse([...owned, '--packaged', '--codex-pin', '0.177.4'])).toThrow(/development copy/);
    expect(() => parse([...owned, '--windows', '--codex-pin', '0.177.4'])).toThrow(/development copy/);
    for (const action of ['stop', 'worker-start', 'extend']) {
      expect(() => parse([action, '--port', '9877', '--codex-pin', '0.177.4'])).toThrow(/doesn't take --codex-pin|needs/);
    }
    expect(parse([...owned, '--mac', '--codex-pin', '0.177.4']).options).toMatchObject({ macOnly: true, codexPin: '0.177.4' });
  });

  it('sends the far script only the version, and records the read-back of both versions in the receipt and the state', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 none none 0\.177\.4$/m);
    const receipt = JSON.parse(output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!.slice('AIO_DEV_APP_RECEIPT '.length));
    expect(receipt.codexPin).toEqual({ requested: '0.177.4', cli: 'codex-cli 0.177.4', protocolStamp: 'codex-cli 0.177.4' });
    expect(output).toContain('Codex pinned for this copy: codex-cli 0.177.4, protocol codex-cli 0.177.4');
    expect(JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')).codexPin).toBe('0.177.4');
  }, LIMIT);

  it('sends none, and records none, when no pin is asked for', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
    expect(code).toBe(0);
    expect(sshLog).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 none none none$/m);
    expect(JSON.parse(output.split('\n').find(row => row.startsWith('AIO_DEV_APP_RECEIPT '))!.slice('AIO_DEV_APP_RECEIPT '.length)).codexPin).toBeNull();
  }, LIMIT);

  it('waits for a remote computer rather than use this Mac, where a copy started by hand would have no pin', async () => {
    const setup = setUp();
    setLoad(setup, 'far', LOADED, QUIET);
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { here: QUIET });
    expect(code).toBe(0);
    expect(output).toContain('waiting for a remote computer that can run this copy (the test Mac is busy');
  }, LIMIT);

  it('fails when its protocol was built by another version, stopping only the copy whose job id it was told', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { scenario: 'pin-stale' });
    expect(code).toBe(1);
    expect(output).toMatch(/protocol codex-cli 0\.178\.0, not codex-cli 0\.177\.4; stopped the Harness copy on port \d+/);
    // never by port alone, where a newer copy that replaced this one would go instead
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(new RegExp(` devapp-stop ${port}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  it('fails, and stops the copy by its job id, when a pinned copy sent no read-back', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { scenario: 'pin-silent' });
    expect(code).toBe(1);
    expect(output).toMatch(/sent no read-back of its Codex pin; stopped the Harness copy on port \d+/);
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
  }, LIMIT);

  it.each([[[] as string[]], [['--codex-pin', '0.177.4']]])('fails, opens no tunnel and stops nothing by port alone, when a ready line came without a job id (%j)', async (pin) => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...pin], { scenario: 'no-job' });
    expect(code).toBe(1);
    expect(output).toContain('was reported ready without its job id; it sent no job id, so it was left running');
    expect(sshLog).not.toMatch(/ devapp-(stop|hold) /);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
  }, LIMIT);

  it('gives no receipt when another start replaced the copy between its ready line and the tunnel', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { scenario: 'replaced-after-ready' });
    expect(code).toBe(1);
    // the far end was asked to hold this start's copy only, and refused the replacement
    expect(sshLog).toMatch(new RegExp(` devapp-hold ${port} ${JOB}$`, 'm'));
    expect(sshLog).not.toMatch(new RegExp(` devapp-hold ${port}$`, 'm'));
    expect(output).toContain('the connection to it from here did not work');
    expect(output).toContain(`is not the ready copy this tunnel was for`);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    // its stop names the job id, so the replacement is left alone
    expect(output).toContain(`left the copy on port ${port} alone: it is not the one this stop was for`);
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(true);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  it('never takes another start\'s tunnel saying held for its own, though both are for the same port', async () => {
    const setup = setUp();
    const port = await freePort();
    // The replacement's tunnel says held, and its browser is the one answering on the port here; this start's far end refused.
    const { code, output } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      scenario: 'replaced-other-held', answers: OTHER_BROWSER,
    });
    expect(code).toBe(1);
    expect(output).toContain('attempt 1: the connection to the far end ended before it was ready (the copy on port');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(output).toContain(`left the copy on port ${port} alone: it is not the one this stop was for`);
    // the copy's own log keeps its reasons, and names its job, so another start's never shares it
    const log = readFileSync(join(setup.dir, 'dev-apps', `${port}.${JOB}.tunnel.log`), 'utf8');
    expect(log).toContain('is not the ready copy this tunnel was for');
    expect(log).not.toContain('held');
  }, LIMIT);

  it('gives no receipt when another browser answers on the port here than the one its far end held, however often it tries', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { answers: OTHER_BROWSER });
    expect(code).toBe(1);
    for (const attempt of [1, 2, 3]) expect(output).toContain(`attempt ${attempt}: port ${port} here answered for another browser than the copy's, so not through this connection`);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  /** Saves the port's record as a newer start would for its own copy, which another browser then answers for. */
  const saveNewerRecord = (setup: Setup, port: number) => {
    mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
    writeFileSync(join(setup.dir, 'dev-apps', `${port}.json`), `${JSON.stringify({ port, data: '/tmp/aio-lt-spec', root: setup.root, job: JOB2, browser: OTHER_BROWSER })}\n`);
  };
  const recordedJob = (setup: Setup, port: number) => (JSON.parse(readFileSync(join(setup.dir, 'dev-apps', `${port}.json`), 'utf8')) as { job: string }).job;

  it('keeps a newer start\'s record when its own tunnel fails because that copy took the port', async () => {
    const setup = setUp();
    const port = await freePort();
    // The newer start saves its record as this one's last attempt finds its browser on the port, before this one gives up.
    let asked = 0;
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      answers: async () => {
        if (++asked === 3) saveNewerRecord(setup, port);
        return OTHER_BROWSER;
      },
    });
    expect(code).toBe(1);
    expect(output).toContain('the connection to it from here did not work');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(recordedJob(setup, port)).toBe(JOB2);
  }, LIMIT);

  it('keeps a newer start\'s record saved before its tunnel came up, though that tunnel said held and ended at once', async () => {
    const setup = setUp();
    const port = await freePort();
    // The newer start's record is saved after this start read the port's record, before this start's tunnel comes up.
    const record = join(setup.dir, 'dev-apps', `${port}.json`);
    const newer = `${JSON.stringify({ port, data: '/tmp/aio-lt-spec', root: setup.root, job: JOB2, browser: OTHER_BROWSER })}\n`;
    writeFileSync(join(setup.fake, 'newer-record'), newer);
    writeFileSync(join(setup.fake, 'after-look-far'), `mkdir -p '${join(setup.dir, 'dev-apps')}' && cp '${join(setup.fake, 'newer-record')}' '${record}'\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      scenario: 'held-then-exit', answers: OTHER_BROWSER,
    });
    expect(code).toBe(1);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(readFileSync(record, 'utf8')).toBe(newer);
  }, LIMIT);

  it('gives way at once when a newer start saved its record before this one\'s tunnel came up', async () => {
    const setup = setUp();
    const port = await freePort();
    const record = join(setup.dir, 'dev-apps', `${port}.json`);
    const newer = `${JSON.stringify({ port, data: '/tmp/aio-lt-spec', root: setup.root, job: JOB2, browser: OTHER_BROWSER })}\n`;
    writeFileSync(join(setup.fake, 'newer-record'), newer);
    writeFileSync(join(setup.fake, 'after-look-far'), `mkdir -p '${join(setup.dir, 'dev-apps')}' && cp '${join(setup.fake, 'newer-record')}' '${record}'\n`);
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { answers: OTHER_BROWSER });
    expect(code).toBe(1);
    expect(output).toContain(`attempt 1: another start has saved its own copy's record for port ${port} here since this one began, so this start gave way`);
    expect(output).not.toContain('attempt 2');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(readFileSync(record, 'utf8')).toBe(newer);
  }, LIMIT);

  /**
   * Takes the port record's lock from another process, as a newer start does, with the same kernel lock dev-app.js takes.
   * Resolves once it is held; `release` lets it go and resolves once it has.
   */
  const holdRecordLock = async (setup: Setup, port: number) => {
    mkdirSync(join(setup.dir, 'dev-apps'), { recursive: true });
    const holder = spawn('perl', ['-e', 'use Fcntl qw(:flock); open(my $l, ">>", $ARGV[0]) or exit 3; flock($l, LOCK_EX) or exit 3; $| = 1; print "held\\n"; while (<STDIN>) {}',
      join(setup.dir, 'dev-apps', `${port}.lock`)], { stdio: ['pipe', 'pipe', 'ignore'] });
    const released = new Promise(resolve => holder.once('close', resolve));
    holders.add(holder);
    await new Promise<void>((resolve, reject) => {
      holder.stdout.once('data', () => resolve());
      holder.once('close', () => reject(new Error('the test could not take the record lock')));
    });
    return { release: async () => { holder.stdin.end(); await released; } };
  };
  const holders = new Set<ChildProcess>();
  afterEach(() => {
    for (const holder of holders) holder.kill();
    holders.clear();
  });
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async (seen: () => boolean) => {
    for (const until = Date.now() + 20_000; !seen() && Date.now() < until;) await pause(50);
  };

  it('waits for the record\'s lock, so a newer start saving its record between this one\'s check and write makes it give way', async () => {
    const setup = setUp();
    const port = await freePort();
    // The newer start holds the lock from before this start's tunnel comes up until it has saved its own copy's record.
    const lock = await holdRecordLock(setup, port);
    const started = run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], { answers: OTHER_BROWSER });
    // This start's tunnel has come up and its save is waiting for the lock; the newer start now saves and lets go.
    await waitFor(() => existsSync(join(setup.fake, 'hold-pids')));
    await pause(500);
    saveNewerRecord(setup, port);
    await lock.release();
    const { code, output, sshLog } = await started;
    expect(code).toBe(1);
    expect(output).toContain(`attempt 1: another start has saved its own copy's record for port ${port} here since this one began, so this start gave way`);
    expect(output).not.toContain('attempt 2');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(recordedJob(setup, port)).toBe(JOB2);
  }, LIMIT);

  it('waits for the record\'s lock before forgetting, so a newer start saving its record meanwhile keeps it', async () => {
    const setup = setUp();
    const port = await freePort();
    // Once this start's last tunnel has saved its record, a newer start takes the lock; this start then fails and stops its copy.
    let asked = 0;
    const newer: { lock?: Awaited<ReturnType<typeof holdRecordLock>> } = {};
    const started = run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      answers: async () => {
        if (++asked === 3) newer.lock = await holdRecordLock(setup, port);
        return OTHER_BROWSER;
      },
    });
    await waitFor(() => existsSync(join(setup.fake, 'ssh.log')) && readFileSync(join(setup.fake, 'ssh.log'), 'utf8').includes(` devapp-stop ${port} ${JOB}`));
    await pause(500);
    // While the newer start holds the lock, this one's record is left as it was.
    expect(recordedJob(setup, port)).toBe(JOB);
    saveNewerRecord(setup, port);
    await newer.lock?.release();
    const { code, output } = await started;
    expect(code).toBe(1);
    expect(output).toContain('the connection to it from here did not work');
    expect(recordedJob(setup, port)).toBe(JOB2);
  }, LIMIT);

  it('never takes a connection that ended after its far end said held, though the port here answers for the copy\'s browser', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      scenario: 'held-then-exit',
      answers: async () => { await new Promise(resolve => setTimeout(resolve, 300)); return true; },
    });
    expect(code).toBe(1);
    expect(output).toMatch(/attempt 1: (the connection ended right after it opened|the far end said it held the copy, but the connection then ended)/);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  it('gives no receipt when its connection closed and another copy answers on the port by the time the receipt is due', async () => {
    const setup = setUp();
    const port = await freePort();
    // The tunnel came up and answered for the copy it held; by the receipt, a replacement answers on the same port.
    let asked = 0;
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      answers: async () => (asked++ === 0 ? BROWSER : OTHER_BROWSER),
    });
    expect(code).toBe(1);
    expect(output).toContain(`port ${port} here no longer answers for the copy on the test Mac that this start launched, so there is no receipt`);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);

  it('keeps the record a newer start saved for the copy that took the port, when it finds the port changed hands', async () => {
    const setup = setUp();
    const port = await freePort();
    // As the port switches to the newer copy's browser, that start has saved its record; this start must leave it.
    let asked = 0;
    const { code, output, sshLog } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--codex-pin', '0.177.4'], {
      answers: async () => {
        if (asked++ === 0) return BROWSER;
        saveNewerRecord(setup, port);
        return OTHER_BROWSER;
      },
    });
    expect(code).toBe(1);
    expect(output).toContain(`port ${port} here no longer answers for the copy on the test Mac that this start launched, so there is no receipt`);
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
    expect(sshLog).toMatch(new RegExp(` devapp-stop ${port} ${JOB}$`, 'm'));
    expect(recordedJob(setup, port)).toBe(JOB2);
  }, LIMIT);

  it('refuses a far end that held the copy without naming its browser, and gives no receipt', async () => {
    const setup = setUp();
    const port = await freePort();
    const { code, output } = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'], { scenario: 'held-unnamed' });
    expect(code).toBe(1);
    expect(output).toContain('attempt 1: the far end held the copy without naming the browser it answers for');
    expect(output).not.toContain('AIO_DEV_APP_RECEIPT');
  }, LIMIT);

  it('joins a copy started with the same pin and replaces one started with another or none', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    const argv = (...pin: string[]) => ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', ...pin.flatMap(version => ['--codex-pin', version])];
    const stops = (log: string) => (log.match(/ devapp-stop /g) ?? []).length;
    expect((await run(setup, argv('0.177.4'))).code).toBe(0);
    setLoad(setup, 'far', LOADED);
    const same = await run(setup, argv('0.177.4'));
    expect(same.code).toBe(0);
    expect(stops(same.sshLog)).toBe(0);
    const other = await run(setup, argv('0.178.0'));
    expect(other.output).toContain("stopping this test's older copy on the test Mac, which is busy");
    expect(stops(other.sshLog)).toBeGreaterThan(0);
  }, LIMIT);

  it('treats a recorded copy with no pin field as having none', async () => {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    const copyFile = join(setup.fake, 'copy-far');
    const { codexPin: _dropped, ...older } = JSON.parse(readFileSync(copyFile, 'utf8'));
    writeFileSync(copyFile, JSON.stringify(older));
    setLoad(setup, 'far', LOADED);
    const again = await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec']);
    expect(again.code).toBe(0);
    expect(again.sshLog).not.toMatch(/ devapp-stop /);
  }, LIMIT);
});

describe('remote-run.sh dev-app commands', () => {
  function farMachine() {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
    temps.push(base);
    copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
    return (args: string[], input = '') => spawnSync('bash', [join(base, 'remote-run.sh'), ...args], { input, encoding: 'utf8' });
  }

  it('refuses a data folder that is not a copy\'s own, a port out of range and a commit that is not one', () => {
    const far = farMachine();
    expect(far(['devapp-start', '9444', 'abc123'], '/Users/someone').status).toBe(4);
    expect(far(['devapp-start', '9444', 'abc123'], '/tmp/aio-lt-a b').status).toBe(4);
    expect(far(['devapp-start', '80', 'abc123'], '/tmp/aio-lt-a').status).toBe(4);
    expect(far(['devapp-start', '9444', 'not;hex'], '/tmp/aio-lt-a').status).toBe(4);
    expect(far(['devapp-start', '9444', 'abc123', 'dev', '1'], '/tmp/aio-lt-a\nplaceholder').status).toBe(4);
  });

  it('reports no copies, and stops one that is not there without complaint', () => {
    const far = farMachine();
    expect(far(['devapp-status']).stdout).toContain('no Harness copies here');
    const stopped = far(['devapp-stop', '9444', JOB]);
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toContain('no copy of that job is left on port 9444');
    expect(stopped.stdout).toContain('AIO_REMOTE_RESULT {"status":"none","reason":""}');
    expect(far(['devapp-shell', '9444'], 'echo hi').status).toBe(3);
  });

  it('has no screen reader for a copy that is not a Windows desktop copy, and takes only its own arguments', () => {
    const far = farMachine();
    const answer = (args: string[]) => JSON.parse(far(args).stdout.trim().slice('AIO_REMOTE_RESULT '.length)) as { status: string; reason: string };
    expect(answer(['devapp-sr', 'start', '9444'])).toMatchObject({ status: 'refused', reason: expect.stringContaining('not a Windows desktop copy') });
    expect(answer(['devapp-sr', 'log', '9444', '3'])).toMatchObject({ status: 'refused' });
    expect(answer(['devapp-sr', 'stop', '9444'])).toMatchObject({ status: 'none' });
    expect(far(['devapp-sr', 'start', '80']).status).toBe(4);
    expect(far(['devapp-sr', 'format', '9444']).status).toBe(4);
    expect(far(['devapp-sr', 'focus', '9444']).status).toBe(0);
    expect(far(['devapp-sr', 'log', '9444', 'x;y']).status).toBe(4);
    expect(far(['devapp-sr']).status).toBe(4);
  });

  it('says how busy the machine is: its 5-minute load, processors and live copies', () => {
    const far = farMachine();
    expect(far(['devapp-load']).status).toBe(4);
    const line = far(['devapp-load', '9444']).stdout.trim();
    expect(line.startsWith('AIO_REMOTE_RESULT ')).toBe(true);
    const load = JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) as Load;
    expect(load.load).toBeGreaterThanOrEqual(0);
    expect(load.cores).toBeGreaterThan(0);
    expect(load).toMatchObject({ copies: 0, limit: 3, copy: null });
  });

  it('says whether a copy\'s debugging port answers on this machine, for the launcher\'s failure report', async () => {
    const far = farMachine();
    expect(far(['devapp-probe']).status).toBe(4);
    expect(far(['devapp-probe', '80']).status).toBe(4);
    // Asked from a child process that does not block this one, so the server below can answer it.
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
    temps.push(base);
    copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
    const probe = (port: number) => new Promise<{ status: string }>((resolve) => {
      const child = spawn('bash', [join(base, 'remote-run.sh'), 'devapp-probe', String(port)]);
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('close', () => resolve(JSON.parse(out.trim().slice('AIO_REMOTE_RESULT '.length)) as { status: string }));
    });
    const server = createHttpServer((request, response) => {
      response.writeHead(request.url === '/json/version' ? 200 : 404);
      response.end('{}');
    });
    const port = await new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
    expect(await probe(port)).toMatchObject({ status: 'answers' });
    await new Promise(resolve => server.close(resolve));
    expect(await probe(port)).toMatchObject({ status: 'silent' });
  });

  describe('devapp-providers', () => {
    const TOOLS = ['claude', 'codex', 'copilot', 'agy', 'opencode', 'cursor-agent', 'grok'];
    const SYSTEM_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    const stub = (dir: string, name: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(dir, name), 0o755);
    };
    /** A login shell that starts with only the system's folders on its PATH, whatever the machine running this has. */
    function farWithHome(homeName: string) {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
      temps.push(base);
      copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
      const home = join(base, homeName);
      mkdirSync(home);
      const loginShell = join(base, 'login-shell');
      // Called as `<shell> -l -c <command> <argument 0>`, the way the script calls the account's shell.
      writeFileSync(loginShell, '#!/bin/bash\n[ "$1 $2" = "-l -c" ] || exit 64\nexec env -i PATH=/usr/bin:/bin HOME="$HOME" /bin/bash -c "$3" "$4"\n');
      chmodSync(loginShell, 0o755);
      const ask = () => {
        const ran = spawnSync('bash', [join(base, 'remote-run.sh'), 'devapp-providers'], { encoding: 'utf8', env: { ...process.env, HOME: home, SHELL: loginShell } });
        expect(ran.status).toBe(0);
        const line = ran.stdout.trim();
        expect(line.startsWith('AIO_REMOTE_RESULT ')).toBe(true);
        return (JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)) as { installed: string[] }).installed;
      };
      /** What is on the folders this machine always has, which the test can't empty. */
      const alreadyThere = TOOLS.filter(name => SYSTEM_DIRS.some(dir => existsSync(join(dir, name))));
      return { home, ask, alreadyThere };
    }

    it('names the tools found on the login shell\'s PATH and the usual install folders, in a fixed order', () => {
      const far = farWithHome('home');
      stub(join(far.home, '.local/bin'), 'codex');
      stub(join(far.home, '.volta/bin'), 'grok');
      stub(join(far.home, '.nvm/versions/node/v24.0.0/bin'), 'copilot');
      const expected = TOOLS.filter(name => ['codex', 'grok', 'copilot'].includes(name) || far.alreadyThere.includes(name));
      expect(far.ask()).toEqual(expected);
    });

    it('does not name a tool that is not there, or a file that is not executable', () => {
      const far = farWithHome('home');
      mkdirSync(join(far.home, '.local/bin'), { recursive: true });
      writeFileSync(join(far.home, '.local/bin/agy'), 'not executable\n');
      expect(far.ask()).toEqual(far.alreadyThere);
    });

    it('leaves out an install folder whose name could break the script written around it', () => {
      const far = farWithHome('home with space');
      stub(join(far.home, '.local/bin'), 'opencode');
      expect(far.ask()).toEqual(far.alreadyThere);
    });
  });

  /**
   * The copy's own launch, run from the real function with stand-ins for `open`, Xvfb and Harness's executable: they record
   * the environment Harness would have been opened with. `mac` picks the `open --env` route or the Linux `env` route.
   */
  function launched(keys: string | null, mac: boolean, signIns: string | null = null) {
    const far = farWithCopies();
    const dir = far.copy(9556, '/tmp/aio-lt-a', false);
    if (keys !== null) writeFileSync(join(dir, 'fake-keys'), `${keys}\n`);
    if (signIns !== null) writeFileSync(join(dir, 'claude-sign-ins'), `${signIns}\n`);
    const bin = join(far.base, 'bin');
    mkdirSync(bin);
    const record = join(far.base, 'seen');
    writeFileSync(join(bin, 'open'), `#!/bin/bash\nprintf '%s\\n' "$@" > ${JSON.stringify(record)}\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'Xvfb'), '#!/bin/bash\necho 99 >&4\nexec sleep 5\n', { mode: 0o755 });
    const executable = join(bin, 'harness');
    writeFileSync(executable, `#!/bin/bash\nenv | grep -E '^(ANTHROPIC_API_KEY|OPENAI_API_KEY|AIO_LIVETEST_FAKE_KEYS|AIO_LIVETEST_CLAUDE_SIGN_INS|DISPLAY|AIO_DEV_USER_DATA_PATH)=' | sort > ${JSON.stringify(record)}\n`, { mode: 0o755 });
    const driver = join(far.base, 'driver.sh');
    const source = readFileSync(join(__dirname, 'remote-run.sh'), 'utf8');
    const start = source.indexOf('devapp_launch_env() {');
    const end = source.indexOf('# Waits, inside devapp-job');
    writeFileSync(driver, [
      'set -u',
      'devapp_port_ok() { return 0; }',
      `devapp_dir() { printf '%s' ${JSON.stringify(dir)}; }`,
      'devapp_fail() { echo "FAIL: $1" >&2; exit 9; }',
      source.slice(start, end),
      `DEVAPP_DIR=${JSON.stringify(dir)}; mode=dev; bundle=; work=${JSON.stringify(far.base)}; data=/tmp/aio-lt-a; port=9556; renderer_port=9557`,
      `executable=${JSON.stringify(executable)}; MAC=${mac ? 1 : 0}`,
      'devapp_open_app',
      'wait',
    ].join('\n'));
    const result = spawnSync('bash', [driver], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH']}` }, timeout: 20_000 });
    // The Linux route starts Harness in the background; give the stand-in a moment to write what it saw.
    for (let tries = 0; tries < 50 && !existsSync(record); tries += 1) spawnSync('sleep', ['0.1']);
    const seen = existsSync(record) ? readFileSync(record, 'utf8') : '';
    far.endAll();
    return { status: result.status, stderr: result.stderr, seen };
  }

  // Folder names only: the copy uses this computer's own sign-in folders where they are (dev-app.js start --claude-sign-in).
  describe('Claude sign-in folders', () => {
    const runner = (base: string, args: string[], home: string, input = '') => spawnSync('bash', [join(base, 'remote-run.sh'), ...args], {
      input, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: 60_000,
    });

    /** A home folder holding one real sign-in folder, a link to it and a plain file, beside each other. */
    function homeWithSignIns() {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-home-')));
      temps.push(home);
      const profiles = join(home, 'Library/Application Support/harness/claude-cli-profiles');
      mkdirSync(join(profiles, 'work-1a2b'), { recursive: true });
      writeFileSync(join(profiles, 'work-1a2b', '.claude.json'), '{}\n');
      symlinkSync(join(profiles, 'work-1a2b'), join(profiles, 'linked-0000'));
      writeFileSync(join(profiles, 'file-0000'), '');
      const untouched = () => [readdirSync(profiles).sort(), readdirSync(join(profiles, 'work-1a2b')), readFileSync(join(profiles, 'work-1a2b', '.claude.json'), 'utf8')];
      return { home, untouched, before: untouched() };
    }

    it('takes only one or two folder names, only for a development copy that is not a queue copy', () => {
      const far = farMachine();
      for (const [mode, owner, names] of [
        ['dev', 'none', '../work'], ['dev', 'none', 'work;id'], ['dev', 'none', 'a,b,c'], ['dev', 'none', 'work,work'], ['dev', 'none', 'work,'],
        ['dev', 'none', 'Work'], ['dev', 'none', 'a'.repeat(54)], ['windows', 'none', 'work'], ['packaged', 'none', 'work'],
        ['dev', '11111111-2222-4333-8444-555555555555', 'work'],
      ]) {
        const result = far(['devapp-start', '9444', 'abc123', mode, '0', 'none', owner, 'none', names], '/tmp/aio-lt-a');
        expect(result.status, `${mode} ${owner} ${names}`).toBe(4);
      }
    });

    it('refuses a name with no folder of its own here, saying which names there are, and changes nothing', () => {
      const far = farWithCopies();
      const { home, untouched, before } = homeWithSignIns();
      for (const [port, names] of [['9560', 'gone-0000'], ['9561', 'linked-0000'], ['9562', 'file-0000'], ['9563', 'work-1a2b,gone-0000']]) {
        const result = runner(far.base, ['devapp-start', port, far.commit, 'dev', '0', 'none', 'none', 'none', names], home, '/tmp/aio-lt-a');
        expect(result.stdout, names).toContain("the Claude sign-in folders this computer's Harness has: work-1a2b\n");
        expect(result.stdout, names).toContain('"status":"refused","reason":"this computer has no Claude sign-in folder of that name"');
        expect(existsSync(join(far.base, 'devapps/apps', port)), names).toBe(false);
      }
      expect(untouched()).toEqual(before);
    }, 120_000);

    it('says before anything is stopped whether every named folder is here, and which are', () => {
      const far = farMachine();
      const { home, untouched, before } = homeWithSignIns();
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
      temps.push(base);
      copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
      for (const [names, present] of [['work-1a2b', true], ['linked-0000', false], ['work-1a2b,gone-0000', false]] as const) {
        expect(runner(base, ['devapp-sign-ins', names], home).stdout, names).toBe(`AIO_REMOTE_RESULT {"present":${present},"names":"work-1a2b"}\n`);
      }
      expect(far(['devapp-sign-ins', 'x;id']).status).toBe(4);
      expect(far(['devapp-sign-ins']).status).toBe(4);
      expect(untouched()).toEqual(before);
    });

    it.each(['harness', 'harness/claude-cli-profiles'])('refuses every folder when %s is a link to somewhere else', (linked) => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
      temps.push(base);
      copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
      const { home } = homeWithSignIns();
      const support = join(home, 'Library/Application Support');
      renameSync(join(support, linked), join(home, 'elsewhere'));
      symlinkSync(join(home, 'elsewhere'), join(support, linked));
      expect(runner(base, ['devapp-sign-ins', 'work-1a2b'], home).stdout).toBe('AIO_REMOTE_RESULT {"present":false,"names":""}\n');
    });

    /** Until `ps` shows the stand-in job by name, which a Mac takes a moment to do after the spawn, it is not yet a copy's. */
    const untilListed = (job: ChildProcess) => {
      for (let tries = 0; tries < 100; tries += 1) {
        if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) return;
        spawnSync('sleep', ['0.1']);
      }
    };

    // No second user can be made here, so an existing system folder stands for another user's sign-in folder. Only the
    // test's own copy of the script is changed, to look for sign-in folders under the root this test gives it.
    it.skipIf(process.getuid?.() === 0)('refuses a folder of another user\'s, and takes one of its own', async () => {
      const foreignRoot = '/usr';
      const foreign = lstatSync(join(foreignRoot, 'bin'));
      expect(lstatSync(foreignRoot).isSymbolicLink()).toBe(false);
      expect(foreign.isDirectory() && !foreign.isSymbolicLink() && foreign.uid !== process.getuid!()).toBe(true);
      const ownRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-own-root-')));
      temps.push(ownRoot);
      mkdirSync(join(ownRoot, 'bin'));
      const far = farWithCopies();
      const script = join(far.base, 'remote-run.sh');
      const rootLine = `devapp_sign_in_root() { printf '%s/Library/Application Support/harness/claude-cli-profiles' "$HOME"; }`;
      const source = readFileSync(script, 'utf8');
      expect(source).toContain(rootLine);
      writeFileSync(script, source.replace(rootLine, `devapp_sign_in_root() { printf '%s' "$SIGN_IN_ROOT_FOR_TEST"; }`));
      const runWith = (signInRoot: string, args: string[], input = '') => spawnSync('bash', [script, ...args], {
        input, encoding: 'utf8', env: { ...process.env, SIGN_IN_ROOT_FOR_TEST: signInRoot }, timeout: 60_000,
      });
      try {
        far.copy(9565, '/tmp/aio-lt-a');
        const job = far.standIns[far.standIns.length - 1];
        untilListed(job);
        expect(runWith(foreignRoot, ['devapp-sign-ins', 'bin']).stdout).toMatch(/"present":false/);
        const start = runWith(foreignRoot, ['devapp-start', '9565', far.commit, 'dev', '0', 'none', 'none', 'none', 'bin'], '/tmp/aio-lt-a');
        expect(start.stdout).toContain('"status":"refused","reason":"this computer has no Claude sign-in folder of that name"');
        expect(job.exitCode).toBeNull();
        expect(job.signalCode).toBeNull();
        expect(runWith(ownRoot, ['devapp-sign-ins', 'bin']).stdout).toBe('AIO_REMOTE_RESULT {"present":true,"names":"bin"}\n');
        expect(runWith(ownRoot, ['devapp-stop', '9565', copyJob(far.base, 9565)]).status).toBe(0);
        expect(await far.exits(job)).toBe(true);
        const taken = runWith(ownRoot, ['devapp-start', '9565', far.commit, 'dev', '0', 'none', 'none', 'none', 'bin'], '/tmp/aio-lt-a');
        expect(taken.stdout).not.toContain('"status":"refused"');
        expect(readFileSync(join(far.base, 'devapps/apps/9565/claude-sign-ins'), 'utf8')).toBe('bin\n');
        expect(readdirSync(ownRoot)).toEqual(['bin']);
        expect(readdirSync(join(ownRoot, 'bin'))).toEqual([]);
      } finally {
        far.endAll();
        runWith(ownRoot, ['devapp-stop', '9565', copyJob(far.base, 9565)]);
      }
    }, 120_000);

    it('launches a copy with the folder names it was started with, and nothing else from its record', () => {
      for (const mac of [true, false]) {
        const given = launched(null, mac, 'home-3c4d,work-1a2b');
        expect(given.status, given.stderr).toBe(0);
        expect(given.seen).toContain('AIO_LIVETEST_CLAUDE_SIGN_INS=home-3c4d,work-1a2b\n');
        for (const record of ['', 'work;id', 'a,b,c', '../x']) {
          const none = launched(null, mac, record);
          expect(none.seen, record).not.toContain('CLAUDE_SIGN_INS');
          expect(none.seen).toContain('AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-a');
        }
      }
    }, 120_000);

    it('joins a copy started with the same folders, never replaces one, and leaves the folders when it stops', async () => {
      const far = farWithCopies();
      const { home, untouched } = homeWithSignIns();
      mkdirSync(join(home, 'Library/Application Support/harness/claude-cli-profiles/home-3c4d'));
      const before = untouched();
      try {
        const dir = far.copy(9564, '/tmp/aio-lt-a');
        writeFileSync(join(dir, 'claude-sign-ins'), 'work-1a2b\n');
        const job = far.standIns[far.standIns.length - 1];
        untilListed(job);
        const record = () => ['claude-sign-ins', 'tree', 'data', 'started'].map(name => readFileSync(join(dir, name), 'utf8'));
        const kept = record();
        const startWith = (names: string, port = '9564') => runner(far.base, ['devapp-start', port, far.commit, 'dev', '0', 'none', 'none', 'none', names], home, '/tmp/aio-lt-a');
        expect(runner(far.base, ['devapp-load', '9564'], home).stdout).toContain('"claudeSignIns":"work-1a2b"');
        expect(startWith('work-1a2b').stdout).toContain('joining the copy already on port 9564');
        // A mistyped name is refused before the running copy is touched.
        expect(startWith('gone-0000').stdout).toContain('this computer has no Claude sign-in folder of that name');
        // Other folders, other files, or the same data folder on another port: a replacement would stop this copy before
        // the new one had built, so each is refused, naming the port to stop, and the copy runs on untouched.
        const refusal = '"status":"refused","reason":"this data folder already has a copy here, which a start with sign-in folders never replaces"';
        for (const [names, port] of [['home-3c4d', '9564'], ['work-1a2b', '9566']]) {
          const turned = startWith(names, port);
          expect(turned.stdout, `${names} ${port}`).toContain("this data folder's copy on port 9564 here was left running; stop it with dev-app.js stop --port 9564");
          expect(turned.stdout, `${names} ${port}`).toContain(refusal);
          expect(existsSync(join(far.base, 'devapps/apps/9566'))).toBe(false);
        }
        writeFileSync(join(dir, 'tree'), 'other-files\n');
        expect(startWith('work-1a2b').stdout).toContain(refusal);
        writeFileSync(join(dir, 'tree'), kept[1]);
        expect(job.exitCode).toBeNull();
        expect(job.signalCode).toBeNull();
        expect(record()).toEqual(kept);
        expect(runner(far.base, ['devapp-stop', '9564', copyJob(far.base, 9564)], home).status).toBe(0);
        expect(await far.exits(job)).toBe(true);
        expect(existsSync(dir)).toBe(false);
        expect(untouched()).toEqual(before);
      } finally {
        far.endAll();
        runner(far.base, ['devapp-stop', '9564', copyJob(far.base, 9564)], home);
        runner(far.base, ['devapp-stop', '9566', copyJob(far.base, 9566)], home);
      }
    }, 120_000);

    it('fails, stopping nothing, when the copy it joined while building is replaced by another data folder\'s ready copy', async () => {
      const far = farWithCopies();
      const { home, untouched, before } = homeWithSignIns();
      try {
        const dir = far.copy(9567, '/tmp/aio-lt-a');
        writeFileSync(join(dir, 'state'), 'building\n');
        writeFileSync(join(dir, 'claude-sign-ins'), 'work-1a2b\n');
        // The start prints the copy's log once it has read the job id and let go of the start lock, which a replacing start
        // needs, so the marker says the replacement can now come.
        writeFileSync(join(dir, 'log'), '[dev app] still building (marker)\n');
        const job = far.standIns[far.standIns.length - 1]!;
        untilListed(job);
        const joining = spawn('bash', [join(far.base, 'remote-run.sh'), 'devapp-start', '9567', far.commit, 'dev', '0', 'none', 'none', 'none', 'work-1a2b'], {
          env: { ...process.env, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'],
        });
        joining.stdin.end('/tmp/aio-lt-a');
        let stdout = '';
        const ended = new Promise<number | null>(resolve => joining.once('close', resolve));
        await new Promise<void>((resolve) => {
          joining.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString();
            if (stdout.includes('still building (marker)')) resolve();
          });
        });
        const joined = readFileSync(join(dir, 'job'), 'utf8').trim();
        // Another start replaces it under the lock, as devapp-start does: a new job id, its own data folder and no sign-ins,
        // ready at once. The same stand-in job keeps running, as the replacement's.
        const other = 'd'.repeat(32);
        writeFileSync(join(dir, 'job'), `${other}\n`);
        writeFileSync(join(dir, 'data'), '/tmp/aio-lt-other\n');
        writeFileSync(join(dir, 'claude-sign-ins'), '\n');
        writeFileSync(join(dir, 'state'), 'ready\n');
        expect(await ended).toBe(0);
        expect(stdout).toContain('joining the copy already on port 9567');
        expect(stdout).toContain(`AIO_REMOTE_RESULT {"status":"failed","reason":"another start replaced this copy while it started","job":"${joined}"}`);
        expect(stdout).not.toContain('"status":"ready"');
        // Its clean-up by that job id leaves the replacement alone.
        const cleanup = runner(far.base, ['devapp-stop', '9567', joined], home);
        expect(cleanup.stdout).toContain('"status":"left"');
        expect([job.exitCode, job.signalCode]).toEqual([null, null]);
        expect(readFileSync(join(dir, 'data'), 'utf8')).toBe('/tmp/aio-lt-other\n');
        expect(untouched()).toEqual(before);
      } finally {
        far.endAll();
        runner(far.base, ['devapp-stop', '9567', copyJob(far.base, 9567)], home);
      }
    }, 120_000);
  });

  // Names only: the copy acts as if it holds these keys (src/main/app/live-test-context.ts), and no key value exists to send.
  describe('fake provider keys', () => {
    const runner = (far: { base: string }, ...args: string[]) => spawnSync('bash', [join(far.base, 'remote-run.sh'), ...args], { encoding: 'utf8' });

    it('takes only the four words, only for a development copy, and refuses before reading anything', () => {
      const far = farMachine();
      for (const [mode, unlock, keys] of [
        ['dev', '0', 'ANTHROPIC_API_KEY=x'], ['dev', '0', 'anthropic;id'], ['dev', '0', 'openai,anthropic'], ['dev', '0', 'anthropic,'],
        ['dev', '0', 'Anthropic'], ['dev', '0', 'anthropic,openai,openai'], ['windows', '0', 'anthropic'], ['packaged', '1', 'openai'],
      ]) {
        expect(far(['devapp-start', '9444', 'abc123', mode, unlock, keys], '/tmp/aio-lt-a').status, `${mode} ${keys}`).toBe(4);
      }
    });

    it('launches a copy with the names of the fake keys it was started with, and never a key', () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9555, '/tmp/aio-lt-a', false);
        const launchEnv = () => runner(far, 'devapp-launch-env', '9555');
        expect(launchEnv().stdout).toBe('');
        for (const [record, expected] of [
          ['none\n', ''],
          ['anthropic\n', 'AIO_LIVETEST_FAKE_KEYS=anthropic\n'],
          ['openai\n', 'AIO_LIVETEST_FAKE_KEYS=openai\n'],
          ['anthropic,openai\n', 'AIO_LIVETEST_FAKE_KEYS=anthropic,openai\n'],
          // Anything but the words devapp-start accepts, in the copy's own record, gives nothing.
          ['ANTHROPIC_API_KEY=sk-real,PATH,openai\n', ''],
          ['openai,anthropic\n', ''],
        ]) {
          writeFileSync(join(dir, 'fake-keys'), record);
          expect(launchEnv().stdout, record).toBe(expected);
        }
        expect(runner(far, 'devapp-launch-env', '80').status).toBe(4);
        expect(runner(far, 'devapp-launch-env', 'x; id').status).toBe(4);
      } finally {
        far.endAll();
      }
    });

    it('opens a Mac copy with the key names as an open --env value, and without them when there are none', () => {
      const both = launched('anthropic,openai', true);
      expect(both.status).toBe(0);
      expect(both.seen).toContain('--env\nAIO_LIVETEST_FAKE_KEYS=anthropic,openai\n');
      expect(both.seen).not.toMatch(/API_KEY/);
      expect(both.seen).toContain('AIO_LIVETEST=1');
      for (const none of [launched('none', true), launched(null, true)]) {
        expect(none.status).toBe(0);
        expect(none.seen).not.toMatch(/API_KEY|FAKE_KEYS/);
        expect(none.seen).toContain('AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-a');
      }
    }, 60_000);

    it('opens a Linux copy with the key names in its environment, and without them when there are none', () => {
      const one = launched('openai', false);
      expect(one.status).toBe(0);
      expect(one.seen).toContain('AIO_LIVETEST_FAKE_KEYS=openai\n');
      expect(one.seen).not.toMatch(/API_KEY/);
      expect(one.seen).toContain('AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-a');
      expect(one.seen).toContain('DISPLAY=:99');
      const none = launched('none', false);
      expect(none.status).toBe(0);
      expect(none.seen).not.toMatch(/API_KEY|FAKE_KEYS/);
      expect(none.seen).toContain('DISPLAY=:99');
    }, 60_000);

    it('joins a copy started with the same keys and replaces one started with others, whatever the files', async () => {
      const far = farWithCopies();
      try {
        const same = far.copy(9557, '/tmp/aio-lt-a');
        writeFileSync(join(same, 'fake-keys'), 'anthropic\n');
        const job = far.standIns[far.standIns.length - 1];
        // A copy is only a copy's once ps shows its name, which a Mac takes a moment to do after the spawn.
        for (let tries = 0; tries < 100; tries += 1) {
          if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
          spawnSync('sleep', ['0.1']);
        }
        const withKeys = (keys: string) => spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-start', '9557', far.commit, 'dev', '0', keys], {
          input: '/tmp/aio-lt-a', encoding: 'utf8', timeout: 60_000,
        });
        const joined = withKeys('anthropic');
        expect(joined.stdout).toContain('joining the copy already on port 9557');
        expect(joined.stdout).toContain('"status":"ready"');
        expect(job.exitCode).toBeNull();
        const replaced = withKeys('openai');
        expect(replaced.stdout).not.toContain('joining the copy');
        expect(await far.exits(job)).toBe(true);
        expect(readFileSync(join(far.base, 'devapps/apps/9557/fake-keys'), 'utf8')).toBe('openai\n');
      } finally {
        far.endAll();
        spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9557', copyJob(far.base, 9557)], { encoding: 'utf8', timeout: 30_000 });
      }
    }, 120_000);
  });

  // One exact Codex version for the copy (scripts/remote-checks/codex-pin.js); the word is checked before anything is read or built.
  describe('Codex pin', () => {
    const runner = (far: { base: string }, ...args: string[]) => spawnSync('bash', [join(far.base, 'remote-run.sh'), ...args], { encoding: 'utf8', timeout: 30_000 });

    /**
     * The checkout files a join asks about the launcher: codex-pin.js itself (it works only in the job folder its checkout is
     * in, so it is copied, with its profile rules reached through a stub), and the app's built live-test rules.
     */
    function builtCheckout(dir: string) {
      const transpile = (source: string, target: string) => {
        mkdirSync(dirname(join(dir, 'repo', target)), { recursive: true });
        writeFileSync(join(dir, 'repo', target), ts.transpileModule(readFileSync(join(__dirname, '../..', source), 'utf8'),
          { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
      };
      transpile('src/main/app/live-test-context.ts', 'dist/main/app/live-test-context.js');
      transpile('src/shared/display-names.ts', 'dist/shared/display-names.js');
      transpile('src/main/providers/account-pool/live-test-shared-sign-in-ids.ts', 'dist/main/providers/account-pool/live-test-shared-sign-in-ids.js');
      mkdirSync(join(dir, 'repo/scripts/remote-checks'), { recursive: true });
      writeFileSync(join(dir, 'repo/scripts/remote-checks/codex-pin.js'), readFileSync(join(__dirname, 'codex-pin.js')));
      writeFileSync(join(dir, 'repo/scripts/remote-checks/live-test-copy.js'),
        `module.exports = require(${JSON.stringify(join(__dirname, 'live-test-copy.js'))});\n`);
    }

    /** What a ready pinned copy has: the job's install and ownership record, and the launcher placed in its profile. */
    function pinnedCopy(far: ReturnType<typeof farWithCopies>, port: number) {
      // remote-run.sh takes the /tmp/ spelling; the profile marker and ownership record hold the real one.
      const data = mkdtempSync('/tmp/aio-lt-join-pin-');
      temps.push(data);
      const dir = far.copy(port, data);
      chmodSync(dir, 0o700);
      // the job's own records, which codex-pin.js requires before it touches the folder
      writeFileSync(join(dir, 'codex-pin-version'), '0.177.4\n');
      const launcher = '#!/bin/sh\necho "codex-cli 0.177.4"\n';
      const jobLauncher = join(dir, 'codex-pin', 'bin', 'codex');
      mkdirSync(dirname(jobLauncher), { recursive: true });
      writeFileSync(jobLauncher, launcher, { mode: 0o700 });
      writeFileSync(join(dir, 'codex-pin', 'pin.json'), '{"version":"0.177.4"}\n');
      writeFileSync(join(dir, 'codex-pin', 'node-path'), `${process.execPath}\n`);
      writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: realpathSync(data) }), { mode: 0o600 });
      prepareOwner({ root: dir, data, executablePath: realpathSync(process.execPath), mode: 'dev', tree: 'a'.repeat(40), port, codexPin: '0.177.4' });
      const placed = codexPin.place(join(dir, 'codex-pin'), data, { job: dir }).target;
      builtCheckout(dir);
      writeFileSync(join(dir, 'codex-pin.json'), '{"requested":"0.177.4"}\n');
      const job = far.standIns[far.standIns.length - 1]!;
      // A copy is only a copy's once ps shows its name, which a Mac takes a moment to do after the spawn.
      for (let tries = 0; tries < 100; tries += 1) {
        if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
        spawnSync('sleep', ['0.1']);
      }
      const start = (pin: string) => spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-start', String(port), far.commit, 'dev', '0', 'none', 'none', pin], {
        input: data, encoding: 'utf8', timeout: 60_000,
      });
      return { dir, placed, jobLauncher, job, start };
    }

    it('takes none or three plain numbers, only for a development copy, and refuses before reading anything', () => {
      const far = farMachine();
      for (const [mode, unlock, pin] of [
        ['dev', '0', 'latest'], ['dev', '0', '0.177'], ['dev', '0', '0.177.4.1'], ['dev', '0', '0.177.4-beta'], ['dev', '0', '0..4'],
        ['dev', '0', '.0.177'], ['dev', '0', '0.177.4;id'], ['dev', '0', '^0.177.4'], ['dev', '0', '$(id)'],
        ['windows', '0', '0.177.4'], ['packaged', '1', '0.177.4'],
      ]) {
        expect(far(['devapp-start', '9444', 'abc123', mode, unlock, 'none', 'none', pin], '/tmp/aio-lt-a').status, `${mode} ${pin}`).toBe(4);
      }
    });

    it('reports the job id of a port\'s folder whose copy no longer runs, so a stop names it, and a replacement there is left', () => {
      const far = farWithCopies();
      const script = join(far.base, 'remote-run.sh');
      try {
        const dir = far.copy(9566, '/tmp/aio-lt-a', false);
        const earlier = 'ab'.repeat(16);
        writeFileSync(join(dir, 'job'), `${earlier}\n`);
        const line = spawnSync('bash', [script, 'devapp-load', '9566'], { encoding: 'utf8' }).stdout.split('\n').find(row => row.startsWith('AIO_REMOTE_RESULT '))!;
        expect(JSON.parse(line.slice('AIO_REMOTE_RESULT '.length))).toMatchObject({ copy: null, kept: true, job: earlier });
        // A newer copy takes the port before the stop arrives: the stop names the earlier job, so the newer one stays.
        const newer = far.copy(9566, '/tmp/aio-lt-b');
        const replacement = far.standIns[far.standIns.length - 1]!;
        writeFileSync(join(newer, 'job'), `${'cd'.repeat(16)}\n`);
        const stopped = spawnSync('bash', [script, 'devapp-stop', '9566', earlier], { encoding: 'utf8', timeout: 30_000 }).stdout;
        expect(stopped).toContain('AIO_REMOTE_RESULT {"status":"left","reason":"another copy is on that port now"}');
        expect(existsSync(newer)).toBe(true);
        expect([replacement.exitCode, replacement.signalCode]).toEqual([null, null]);
        // A stopped copy from before ids existed is given none: a file made there outside the start lock could keep a folder
        // that is being removed. Its stop names nothing, and the next start's tidying removes it.
        const legacy = far.copy(9568, '/tmp/aio-lt-c', false);
        const old = spawnSync('bash', [script, 'devapp-load', '9568'], { encoding: 'utf8' }).stdout.split('\n').find(row => row.startsWith('AIO_REMOTE_RESULT '))!;
        expect(JSON.parse(old.slice('AIO_REMOTE_RESULT '.length))).toMatchObject({ copy: null, kept: true, job: '' });
        expect(existsSync(join(legacy, 'job'))).toBe(false);
        // and with no folder on the port there is no job to name
        const empty = spawnSync('bash', [script, 'devapp-load', '9567'], { encoding: 'utf8' }).stdout.split('\n').find(row => row.startsWith('AIO_REMOTE_RESULT '))!;
        expect(JSON.parse(empty.slice('AIO_REMOTE_RESULT '.length))).toMatchObject({ copy: null, kept: false, job: '' });
      } finally {
        far.endAll();
      }
    });

    it('reports the pin and job id of a running copy to the start that looks at it, and none for a copy without a pin', () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9558, '/tmp/aio-lt-a');
        const load = () => spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-load', '9558'], { encoding: 'utf8' }).stdout;
        expect(load()).toContain('"codexPin":"none"');
        // A copy made before job ids existed is given one as it is looked at, so a later stop can name it.
        const id = readFileSync(join(dir, 'job'), 'utf8').trim();
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        const line = load().split('\n').find(row => row.startsWith('AIO_REMOTE_RESULT '))!;
        expect(JSON.parse(line.slice('AIO_REMOTE_RESULT '.length)).copy).toMatchObject({ job: id, codexPin: 'none' });
        writeFileSync(join(dir, 'codex-pin-version'), '0.177.4\n');
        expect(load()).toContain('"codexPin":"0.177.4"');
      } finally {
        far.endAll();
      }
    });

    it('holds a tunnel only for the copy named by its job id, naming its browser, and lets go once another copy has the port', async () => {
      const far = farWithCopies();
      const script = join(far.base, 'remote-run.sh');
      let hold: ChildProcess | undefined;
      let browser: Server | undefined;
      try {
        const dir = far.copy(9561, '/tmp/aio-lt-a');
        const job = 'ab'.repeat(16);
        writeFileSync(join(dir, 'job'), `${job}\n`);
        // by port alone, for another copy's id, or for something that is no id, it refuses before saying held; and for
        // its own copy while nothing answers on the copy's debugging port to name its browser
        for (const args of [[], ['cd'.repeat(16)], ['not-a-job'], [job]]) {
          const ran = spawnSync('bash', [script, 'devapp-hold', '9561', ...args], { encoding: 'utf8', timeout: 10_000 });
          expect(ran.status, args.join(' ')).toBe(4);
          expect(ran.stdout).not.toMatch(/^held/m);
        }
        expect(spawnSync('bash', [script, 'devapp-hold', '9561', job], { encoding: 'utf8', timeout: 10_000 }).stdout)
          .toContain('the copy on port 9561 did not name its browser on its debugging port');
        expect(readdirSync(join(far.base, 'devapps', 'holds'))).toEqual([]);
        browser = await standInBrowser(9561, BROWSER);
        hold = spawn('bash', [script, 'devapp-hold', '9561', job], { stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        hold.stdout!.on('data', (chunk) => { out += chunk; });
        const ended = new Promise<number | null>(resolve => hold!.once('exit', code => resolve(code)));
        const said = Date.now();
        while (out !== `held ${BROWSER}\n` && Date.now() - said < 10_000) await new Promise(resolve => setTimeout(resolve, 100));
        expect(out).toBe(`held ${BROWSER}\n`);
        // a replacement gives the port's copy another id; the tunnel then closes rather than reach it
        writeFileSync(join(dir, 'job'), `${'cd'.repeat(16)}\n`);
        expect(await ended).toBe(0);
        expect(readdirSync(join(far.base, 'devapps', 'holds'))).toEqual([]);
      } finally {
        hold?.kill('SIGKILL');
        browser?.close();
        far.endAll();
      }
    }, 30_000);

    it('ends every tunnel held to the copy it replaces, and launches the new copy only once each has gone', async () => {
      const far = farWithCopies();
      const script = join(far.base, 'remote-run.sh');
      const children: ChildProcess[] = [];
      const browser = await standInBrowser(9562, BROWSER);
      try {
        const dir = far.copy(9562, '/tmp/aio-lt-a');
        writeFileSync(join(dir, 'job'), `${'ab'.repeat(16)}\n`);
        // other files than the start sends, so the start replaces this copy rather than join it
        writeFileSync(join(dir, 'tree'), 'old\n');
        const hold = spawn('bash', [script, 'devapp-hold', '9562', 'ab'.repeat(16)], { stdio: ['ignore', 'pipe', 'ignore'] });
        children.push(hold);
        let out = '';
        hold.stdout!.on('data', (chunk) => { out += chunk; });
        const holdEnded = new Promise<number | null>(resolve => hold.once('exit', code => resolve(code)));
        for (const said = Date.now(); out !== `held ${BROWSER}\n` && Date.now() - said < 10_000;) await new Promise(resolve => setTimeout(resolve, 100));
        expect(out).toBe(`held ${BROWSER}\n`);
        // a far end that will not go when asked, as a wedged one would not
        const stubborn = spawn('bash', ['-c', 'trap "" TERM; while :; do sleep 0.2; done', 'devapp-hold', '9562', 'stub'], { stdio: 'ignore' });
        children.push(stubborn);
        const stubbornEnded = new Promise<boolean>(resolve => stubborn.once('exit', () => resolve(true)));
        writeFileSync(join(far.base, 'devapps', 'holds', `9562.${stubborn.pid}`), '');

        const starting = spawn('bash', [script, 'devapp-start', '9562', far.commit, 'dev'], { stdio: ['pipe', 'pipe', 'pipe'] });
        children.push(starting);
        starting.stdin!.end('/tmp/aio-lt-a');
        const startEnded = new Promise<void>(resolve => starting.once('exit', () => resolve()));
        // asked to go, the real far end goes at once rather than at its next look
        expect(await holdEnded).toBe(0);
        await new Promise(resolve => setTimeout(resolve, 1_500));
        expect(stubborn.exitCode).toBeNull();
        expect(existsSync(join(dir, 'started'))).toBe(false);
        expect(readFileSync(join(dir, 'job'), 'utf8').trim()).not.toBe('ab'.repeat(16));
        // the one that would not go is killed, and only then is the new copy launched
        expect(await stubbornEnded).toBe(true);
        await startEnded;
        expect(existsSync(join(dir, 'started'))).toBe(true);
        expect(readdirSync(join(far.base, 'devapps', 'holds'))).toEqual([]);
      } finally {
        for (const child of children) child.kill('SIGKILL');
        browser.close();
        far.endAll();
        spawnSync('bash', [script, 'devapp-stop', '9562', copyJob(far.base, 9562)], { encoding: 'utf8', timeout: 30_000 });
      }
    }, 120_000);

    it('gives a ready line that carries the job id, with the job\'s read-back for a pinned copy, and a failed one with the id for a replaced copy', () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9559, '/tmp/aio-lt-a', false);
        const job = 'ab'.repeat(16);
        writeFileSync(join(dir, 'job'), `${job}\n`);
        const source = readFileSync(join(__dirname, 'remote-run.sh'), 'utf8');
        const slice = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to));
        const driver = join(far.base, 'ready.sh');
        const ready = (asked: string) => {
          writeFileSync(driver, ['set -u', "RESULT_PREFIX='AIO_REMOTE_RESULT '",
            slice('devapp_result() {', '# On a Mac Harness is opened through the app launcher'),
            slice('devapp_same_job() {', '# The job lives as long as the copy.'), slice('devapp_codex_pin_held() {', 'devapp_fail() {'),
            `devapp_ready_result ${JSON.stringify(dir)} ${asked}`].join('\n'));
          return spawnSync('bash', [driver], { encoding: 'utf8' }).stdout;
        };
        expect(ready(job)).toBe(`AIO_REMOTE_RESULT {"status":"ready","reason":"","job":"${job}"}\n`);
        const readback = '{"requested":"0.177.4","cli":"codex-cli 0.177.4","protocolStamp":"codex-cli 0.177.4","protocolCheck":"current","matches":true}';
        writeFileSync(join(dir, 'codex-pin.json'), `${readback}\n`);
        const line = ready(job);
        expect(line).toBe(`AIO_REMOTE_RESULT {"status":"ready","reason":"","codexPin":${readback},"job":"${job}"}\n`);
        expect(JSON.parse(line.slice('AIO_REMOTE_RESULT '.length))).toMatchObject({ codexPin: { cli: 'codex-cli 0.177.4' }, job });
        // another start's copy in the same folder is never reported as this one; the id is this start's, which stops nothing there
        const stale = 'cd'.repeat(16);
        expect(ready(stale)).toBe(`AIO_REMOTE_RESULT {"status":"failed","reason":"another start replaced this copy while it started","job":"${stale}"}\n`);
      } finally {
        far.endAll();
      }
    });

    it('joins a copy started with the same pin and replaces one started with another or none, clearing the old read-back', async () => {
      const far = farWithCopies();
      try {
        const copy = pinnedCopy(far, 9560);
        const joined = copy.start('0.177.4');
        expect(joined.stdout).toContain('joining the copy already on port 9560');
        expect(joined.stdout).toContain('"status":"ready","reason":"","codexPin":{"requested":"0.177.4"}');
        // A copy made before job ids existed is given one as it is joined, and the ready line carries it.
        const id = readFileSync(join(copy.dir, 'job'), 'utf8').trim();
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        expect(joined.stdout).toContain(`,"job":"${id}"}`);
        expect(copy.job.exitCode).toBeNull();
        const replaced = copy.start('0.178.0');
        expect(replaced.stdout).not.toContain('joining the copy');
        expect(await far.exits(copy.job)).toBe(true);
        expect(readFileSync(join(copy.dir, 'codex-pin-version'), 'utf8')).toBe('0.178.0\n');
        expect(existsSync(join(copy.dir, 'codex-pin.json'))).toBe(false);
      } finally {
        far.endAll();
        spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9560', copyJob(far.base, 9560)], { encoding: 'utf8', timeout: 30_000 });
      }
    }, 120_000);

    it.each([
      ['lost its launcher', (placed: string) => rmSync(placed), 'pinned launcher is gone'],
      ['had its launcher swapped', (placed: string) => writeFileSync(placed, '#!/bin/sh\necho "codex-cli 0.179.0"\n'), 'not the one issued to it'],
      // Bytes and version unchanged: only the app's own file rules see these.
      ['had its launcher made writable by its group', (placed: string) => chmodSync(placed, 0o770), 'not writable by others'],
      ['had its launcher given a second name', (placed: string) => linkSync(placed, `${placed}-again`), 'no other name'],
      ['had both its launchers swapped alike', (placed: string, job: string) => [placed, job].forEach(file => writeFileSync(file, '#!/bin/sh\necho "codex-cli 0.177.4" \n')), 'not the one issued to it'],
    ])('does not report a joined copy ready once it has %s, whatever its build read back, and stops it', async (_name, spoil, reason) => {
      const far = farWithCopies();
      try {
        const copy = pinnedCopy(far, 9561);
        spoil(copy.placed, copy.jobLauncher);
        const joined = copy.start('0.177.4');
        expect(joined.stdout).toContain('joining the copy already on port 9561');
        expect(joined.stdout).toContain(reason);
        expect(joined.stdout).toContain('"status":"failed","reason":"the copy no longer held its pinned Codex');
        expect(joined.stdout).not.toContain('"status":"ready"');
        expect(await far.exits(copy.job)).toBe(true);
        expect(existsSync(copy.dir)).toBe(false);
      } finally {
        far.endAll();
      }
    }, 120_000);

    it('leaves alone a newer copy that replaced the one it joined while its held check ran, though that check failed', async () => {
      const far = farWithCopies();
      try {
        const copy = pinnedCopy(far, 9562);
        writeFileSync(join(copy.dir, 'job'), `${'a'.repeat(32)}\n`);
        rmSync(copy.placed);
        // The held check runs outside the start lock: this Node stands in for it, and meanwhile another start replaces the
        // copy in the same folder (a new job id) before the check fails.
        const newer = 'b'.repeat(32);
        const node = join(far.base, 'node-replaced');
        writeFileSync(node, `#!/bin/sh\nprintf '%s\\n' ${newer} > ${JSON.stringify(join(copy.dir, 'job'))}\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o700 });
        writeFileSync(join(copy.dir, 'codex-pin', 'node-path'), `${node}\n`);
        const joined = copy.start('0.177.4');
        expect(joined.stdout).toContain('joining the copy already on port 9562');
        expect(joined.stdout).toContain(`"status":"failed","reason":"another start replaced this copy while it started","job":"${'a'.repeat(32)}"`);
        expect(existsSync(copy.dir)).toBe(true);
        expect(readFileSync(join(copy.dir, 'job'), 'utf8')).toBe(`${newer}\n`);
        expect([copy.job.exitCode, copy.job.signalCode]).toEqual([null, null]);
      } finally {
        far.endAll();
        spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9562', copyJob(far.base, 9562)], { encoding: 'utf8', timeout: 30_000 });
      }
    }, 120_000);

    it('stops by job id only the copy that job made, and takes nothing but a job id or a queue owner', async () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9563, '/tmp/aio-lt-a');
        const job = far.standIns[far.standIns.length - 1]!;
        writeFileSync(join(dir, 'job'), `${'c'.repeat(32)}\n`);
        const stop = (...args: string[]) => runner(far, 'devapp-stop', '9563', ...args);
        for (const bad of ['', 'C'.repeat(32), 'c'.repeat(31), `${'c'.repeat(32)};id`]) expect(stop(bad).status, bad).toBe(4);
        // A port alone names whatever copy is there now, so it stops nothing (verifier round 2, 30 Dec), nor does a second word.
        for (const bad of [[], ['c'.repeat(32), 'extra']]) {
          const refused = stop(...bad);
          expect(refused.status, bad.join(' ')).toBe(4);
          expect(refused.stdout, bad.join(' ')).not.toContain('stopped');
        }
        expect(existsSync(dir)).toBe(true);
        expect([job.exitCode, job.signalCode]).toEqual([null, null]);
        const stale = stop('d'.repeat(32));
        expect(stale.stdout).toContain('left the copy on port 9563 alone');
        // and its result line says so, which is how dev-app.js knows to keep the newer copy's record here
        expect(stale.stdout).toContain('AIO_REMOTE_RESULT {"status":"left","reason":"another copy is on that port now"}');
        expect(existsSync(dir)).toBe(true);
        expect([job.exitCode, job.signalCode]).toEqual([null, null]);
        const own = stop('c'.repeat(32));
        expect(own.stdout).toContain('stopped the Harness copy on port 9563');
        expect(own.stdout).toContain('AIO_REMOTE_RESULT {"status":"stopped","reason":""}');
        expect(await far.exits(job)).toBe(true);
        expect(existsSync(dir)).toBe(false);
        // stopped already (as the far side does to a copy that lost its pin), so the launcher's own stop finds nothing of it
        const none = stop('c'.repeat(32)).stdout;
        expect(none).toContain('no copy of that job is left on port 9563');
        expect(none).toContain('AIO_REMOTE_RESULT {"status":"none","reason":""}');
      } finally {
        far.endAll();
      }
    }, 60_000);

    /**
     * A copy's pinned Codex as it runs (the recorded Node given the package's entry, and the native Codex it starts), started
     * by this test outside any job's group, as the detached broker is; and the same user's processes that only name the pin
     * folder or its files.
     */
    function pinProcesses(dir: string, started: ChildProcess[]) {
      const pin = join(dir, 'codex-pin');
      const entry = join(pin, 'node_modules/@openai/codex/bin/codex.js');
      const native = join(pin, 'node_modules/@openai/codex-native/codex');
      mkdirSync(dirname(entry), { recursive: true });
      mkdirSync(dirname(native), { recursive: true });
      writeFileSync(entry, 'setTimeout(() => {}, 60_000);\n');
      // A link to Node stands in for the native Codex: ps names a process by the path it was started as, and a Mac kills a
      // copied system program.
      symlinkSync(process.execPath, native);
      writeFileSync(join(pin, 'pin.json'), `${JSON.stringify({ version: '0.177.4', cli: 'codex-cli 0.177.4', entry })}\n`);
      writeFileSync(join(pin, 'node-path'), `${process.execPath}\n`);
      const launch = (command: string, args: string[]) => {
        const child = spawn(command, args, { stdio: 'ignore', detached: true });
        started.push(child);
        return child;
      };
      const pinned = [launch(process.execPath, [entry]), launch(native, ['-e', 'setTimeout(() => {}, 60_000)'])];
      const bystanders = [
        launch('bash', ['-c', 'sleep 60; true', `${pin}/`]),
        launch(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', entry]),
        launch('bash', ['-c', 'sleep 60; true', native]),
      ];
      // ps names a process only once it has started, which a Mac takes a moment to do
      for (let tries = 0; tries < 100; tries += 1) {
        const listed = spawnSync('ps', ['-ww', '-axo', 'command='], { encoding: 'utf8' }).stdout ?? '';
        if (listed.includes(`${native} -e`) && listed.includes(`${process.execPath} ${entry}`)) break;
        spawnSync('sleep', ['0.1']);
      }
      return { pinned, bystanders };
    }

    it('stops the pinned Codex processes a copy ran, and no process that merely names its pin folder', async () => {
      const far = farWithCopies();
      const started: ChildProcess[] = [];
      try {
        const dir = far.copy(9564, '/tmp/aio-lt-a');
        const { pinned, bystanders } = pinProcesses(dir, started);
        expect(runner(far, 'devapp-stop', '9564', copyJob(far.base, 9564)).stdout).toContain('stopped the Harness copy on port 9564');
        for (const child of pinned) expect(await far.exits(child)).toBe(true);
        for (const child of bystanders) expect([child.exitCode, child.signalCode], child.spawnargs.join(' ')).toEqual([null, null]);
      } finally {
        far.endAll();
        for (const child of started) child.kill('SIGKILL');
      }
    }, 60_000);

    it('stops the pinned Codex processes as the copy\'s job leaves by itself, not only on a stop', async () => {
      const far = farWithCopies();
      const started: ChildProcess[] = [];
      try {
        // No stand-in: the real job runs, leading its own group as a start makes it, and leaves through its exit handler (the
        // one a time limit's signal also ends in) when it finds no snapshot to check out.
        const dir = far.copy(9565, '/tmp/aio-lt-a', false);
        writeFileSync(join(dir, 'commit'), `${far.commit}\n`);
        const { pinned, bystanders } = pinProcesses(dir, started);
        const job = spawn('bash', [join(far.base, 'remote-run.sh'), 'devapp-job', '9565'], { detached: true, stdio: 'ignore' });
        started.push(job);
        expect(await far.exits(job)).toBe(true);
        expect(readFileSync(join(dir, 'reason'), 'utf8')).toContain('could not read the snapshot');
        for (const child of pinned) expect(await far.exits(child)).toBe(true);
        for (const child of bystanders) expect([child.exitCode, child.signalCode], child.spawnargs.join(' ')).toEqual([null, null]);
      } finally {
        far.endAll();
        for (const child of started) { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }
      }
    }, 60_000);
  });

  /**
   * A far machine holding copies whose jobs are stand-ins: processes named as a copy's job is, which these tests own.
   * Every case ends before a job would start (taken or full), so nothing is built, here or on a Mac.
   */
  function farWithCopies() {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-far-')));
    temps.push(base);
    copyFileSync(join(__dirname, 'remote-run.sh'), join(base, 'remote-run.sh'));
    const repo = join(base, 'repo.git');
    git(base, 'init', '-q', '--bare', repo);
    const emptyTree = git(repo, 'hash-object', '-t', 'tree', '-w', '/dev/null');
    const commit = git(repo, 'commit-tree', emptyTree, '-m', 'snapshot');
    const standIns: ChildProcess[] = [];
    const copy = (port: number, data: string, alive = true, mode = 'dev') => {
      const dir = join(base, 'devapps/apps', String(port));
      mkdirSync(join(dir, 'repo'), { recursive: true });
      writeFileSync(join(dir, 'data'), `${data}\n`);
      writeFileSync(join(dir, 'tree'), `${emptyTree}\n`);
      writeFileSync(join(dir, 'mode'), `${mode}\n`);
      writeFileSync(join(dir, 'state'), 'ready\n');
      writeFileSync(join(dir, 'started'), `${Math.floor(Date.now() / 1000)}\n`);
      if (alive) {
        // Two commands, so bash stays and keeps the job's name in its command line rather than becoming `sleep`.
        const job = spawn('bash', ['-c', 'sleep 60; true', 'devapp-job', String(port)], { detached: true, stdio: 'ignore' });
        standIns.push(job);
        writeFileSync(join(dir, 'pid'), `${job.pid}\n`);
      } else {
        writeFileSync(join(dir, 'pid'), '999999\n');
      }
      return dir;
    };
    const start = (port: number, data: string, mode = 'dev', env: NodeJS.ProcessEnv = {}) => spawnSync('bash', [join(base, 'remote-run.sh'), 'devapp-start', String(port), commit, mode], {
      input: data, encoding: 'utf8', env: { ...process.env, ...env },
    });
    // A stopped stand-in stays a zombie until this process collects it, so its exit event is the proof.
    const exits = (job: ChildProcess) => new Promise<boolean>((resolve) => {
      if (job.exitCode !== null || job.signalCode !== null) return resolve(true);
      const timer = setTimeout(() => resolve(false), 5_000);
      job.once('exit', () => { clearTimeout(timer); resolve(true); });
    });
    const endAll = () => { for (const job of standIns) { try { process.kill(-job.pid!, 'SIGKILL'); } catch { /* gone */ } } };
    const stop = (port: number) => spawnSync('bash', [join(base, 'remote-run.sh'), 'devapp-stop', String(port)], { encoding: 'utf8', timeout: 60_000 });
    return { base, copy, start, standIns, exits, endAll, commit, stop };
  }

  /** A copy's debugging port, as far as /json/version goes: it names the browser `id`, pretty-printed as Chromium does. */
  async function standInBrowser(port: number, id: string): Promise<Server> {
    const server = createHttpServer((request, response) => {
      response.writeHead(request.url === '/json/version' ? 200 : 404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ Browser: 'Chrome/140.0.0.0', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/${id}` }, null, 3));
    });
    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
    return server;
  }

  /**
   * A stand-in for the Windows side: a folder where WSL would mount the drives, with a PowerShell that records how it
   * was called (and the token it saw in its environment) and answers as the real script does, per `scenario`. Only
   * remote-run.sh's own handling is tested here; the Windows script itself runs only on Windows.
   */
  function farWithWindows(withPowerShell = true) {
    const far = farWithCopies();
    const mount = join(far.base, 'mnt');
    const bin = join(mount, 'c/Windows/System32/WindowsPowerShell/v1.0');
    mkdirSync(join(mount, 'c/Temp'), { recursive: true });
    if (withPowerShell) {
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'powershell.exe'), String.raw`#!/bin/bash
echo "$*" >> "$AIO_WINDOWS_MOUNT/calls.log"
case "$*" in *GetTempPath*) printf 'C:\\Temp\\\r\n'; exit 0 ;; esac
printf '%s' "$AIO_WORKER_TOKEN" > "$AIO_WINDOWS_MOUNT/token-seen"
printf '%s' "$WSLENV" > "$AIO_WINDOWS_MOUNT/wslenv-seen"
printf '%s' "$AIO_WORKER_CODEX_IDENTITY" > "$AIO_WINDOWS_MOUNT/identity-seen"
for f in "$AIO_WINDOWS_MOUNT"/c/Temp/aio-lt-winworker-*.ps1; do cp "$f" "$AIO_WINDOWS_MOUNT/script-seen"; done 2>/dev/null
ls "$AIO_WINDOWS_MOUNT/c/Temp" > "$AIO_WINDOWS_MOUNT/temp-during"
# The fixture folder of the worker on the port, as the real script keeps it: a start writes the node it is given (-NodeId) there,
# and a stop reads it and removes the folder. The replace scenarios begin with an earlier worker (cccc...) already there.
fixture="$AIO_WINDOWS_MOUNT/fixture-node"
given="$(printf '%s\n' "$*" | sed -n 's/.*-NodeId \([0-9a-f-]*\).*/\1/p')"
held() { if [ -s "$fixture" ]; then printf '"%s"' "$(cat "$fixture")"; else printf null; fi; }
make() { printf '%s\n' "$given" > "$fixture"; }
case "$(cat "$AIO_WINDOWS_MOUNT/scenario" 2>/dev/null)" in
  replace-*) [ -e "$AIO_WINDOWS_MOUNT/seeded" ] || { touch "$AIO_WINDOWS_MOUNT/seeded"; echo cccccccc-1111-4222-8333-dddddddddddd > "$fixture"; } ;;
esac
case "$(cat "$AIO_WINDOWS_MOUNT/scenario" 2>/dev/null)" in
  silent) exit 0 ;;
  hang) case "$*" in *'-Action start'*) echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60 ;; esac
        printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true}\r\n' ;;
  hang-relay-once) case "$*" in *'-Action start'*) make; echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60 ;; esac
        if [ -e "$AIO_WINDOWS_MOUNT/stopped-once" ]; then printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":%s,"registryGone":true,"installedRelayUnchanged":null}\r\n' "$(held)"
        else touch "$AIO_WINDOWS_MOUNT/stopped-once"; printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":%s,"registryGone":true,"installedRelayUnchanged":false}\r\n' "$(held)"; fi
        rm -f "$fixture" ;;
  hang-unclean) case "$*" in *'-Action start'*) echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60 ;; esac
        printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":false,"folderGone":true,"nodeId":null}\r\n' ;;
  hang-relay-changed) case "$*" in *'-Action start'*) make; echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60 ;; esac
        printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":%s,"registryGone":true,"installedRelayUnchanged":false}\r\n' "$(held)"; rm -f "$fixture" ;;
  unclean) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":false,"folderGone":true}\r\n' ;;
  replace-cut) case "$*" in
       *'-Action start'*) rm -f "$fixture"; make
                          if [ -e "$AIO_WINDOWS_MOUNT/started-once" ]; then echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60; fi
                          touch "$AIO_WINDOWS_MOUNT/started-once"
                          printf 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"%s","replacedNodeId":null}\r\n' "$given" ;;
       *) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":%s,"registryGone":true,"installedRelayUnchanged":true}\r\n' "$(held)"; rm -f "$fixture" ;;
     esac ;;
  replace-ready | replace-twice) case "$*" in
       *'-Action start'*) replaced="$(held)"; make
                          printf 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"%s","replacedNodeId":%s,"name":"w","folder":"f","workspace":"w"}\r\n' "$given" "$replaced" ;;
       *) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":%s,"registryGone":true,"installedRelayUnchanged":true}\r\n' "$(held)"; rm -f "$fixture" ;;
     esac ;;
  registry-left) case "$*" in
       *'-Action stop'*) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":false,"nodeId":null,"registryGone":false,"installedRelayUnchanged":true}\r\n' ;;
       *) printf 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"n","name":"w","folder":"f","workspace":"w"}\r\n' ;;
     esac ;;
  node-once) case "$*" in
       *'-Action stop'*) if [ -e "$AIO_WINDOWS_MOUNT/stopped-once" ]; then printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":null}\r\n'
                         else touch "$AIO_WINDOWS_MOUNT/stopped-once"; printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"}\r\n'; fi ;;
       *) printf 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"n","name":"w","folder":"f","workspace":"w"}\r\n' ;;
     esac ;;
  *) case "$*" in
       *' start '*|*'-Action start'*) printf 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"n","name":"w","folder":"f","workspace":"w"}\r\n' ;;
       *) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true}\r\n' ;;
     esac ;;
esac
`);
      chmodSync(join(bin, 'powershell.exe'), 0o755);
    }
    const run = (args: string[], input = '', env: NodeJS.ProcessEnv = {}) => spawnSync('bash', [join(far.base, 'remote-run.sh'), ...args], {
      input, encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: mount, ...env },
    });
    const read = (name: string) => (existsSync(join(mount, name)) ? readFileSync(join(mount, name), 'utf8') : '');
    // A stand-in job is only a copy's once ps shows its name, which a Mac takes a moment to do after the spawn.
    const copy = (port: number, data: string) => {
      const dir = far.copy(port, data);
      const job = far.standIns[far.standIns.length - 1];
      for (let tries = 0; tries < 100; tries += 1) {
        if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
        spawnSync('sleep', ['0.1']);
      }
      return dir;
    };
    // The copy's remote nodes server, as far as the start's check can tell: something here accepting on the port.
    const servers: ReturnType<typeof createServer>[] = [];
    const listen = () => new Promise<string>((resolve, reject) => {
      const server = createServer(socket => socket.destroy());
      servers.push(server);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(String((server.address() as { port: number }).port)));
    });
    const endAll = () => {
      far.endAll();
      for (const server of servers) server.close();
    };
    // The node each start gave Windows (-NodeId), in order.
    const given = () => [...read('calls.log').matchAll(/-NodeId ([0-9a-f-]+)/g)].map(match => match[1]!);
    return { ...far, copy, endAll, given, listen, mount, run, read, scenario: (value: string) => writeFileSync(join(mount, 'scenario'), value) };
  }

  it('refuses a bad port, the installed Harness\'s port or a token that is not one word, before anything else', () => {
    const far = farWithWindows();
    try {
      expect(far.run(['devapp-worker-start', '80', '49791', WORKER_START_ID], 'token\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '4878', WORKER_START_ID], 'token\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID], 'two words\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID], '\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID], `${'x'.repeat(4097)}\n`).status).toBe(4);
      expect(far.read('calls.log')).toBe('');
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('gives Windows this Linux space\'s address as a second way to reach the coordinator, for a start only', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'placeholder-token\n');
      far.run(['devapp-worker-stop', '9444']);
      const calls = far.read('calls.log').split('\n');
      expect(calls.find((line) => line.includes('-Action start'))).toMatch(new RegExp(`-CoordinatorPort ${coordinator} -LinuxAddress (none|(?!127\\.)\\d{1,3}(\\.\\d{1,3}){3}) -CoordinatorHost none -NodeId [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`));
      // Only a start is given the node its worker registers as.
      expect(calls.find((line) => line.includes('-Action stop'))).toMatch(/-LinuxAddress none -CoordinatorHost none$/);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('refuses a Codex sign-in account that is not one plain email address before touching Windows', () => {
    const far = farWithWindows();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      for (const bad of ['no-at-sign', 'a b@example.org', 'a@example.org;id', 'a@example.org$(id)', "a'@example.org", 'a@b', `${'x'.repeat(65)}@example.org`]) {
        expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, bad], 'token\n').status, bad).toBe(4);
      }
      expect(far.read('calls.log')).toBe('');
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('gives Windows the Codex sign-in account only through the environment, and the script writes it as a worker-local policy', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      expect(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID, 'someone@example.org'], 'placeholder-token\n').stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
      expect(far.read('identity-seen')).toBe('someone@example.org');
      expect(far.read('wslenv-seen')).toContain('AIO_WORKER_CODEX_IDENTITY');
      expect(far.read('calls.log')).not.toContain('someone@example.org');
      // The Windows script itself runs only on Windows; its policy handling is pinned here by reading what was sent.
      const sent = far.read('script-seen');
      expect(sent).toContain('$settings["codexDeviceLogin"] = [ordered]@{ enabled = $true; expectedIdentity = $wantPolicy }');
      expect(sent).toContain('$havePolicy -ceq $wantPolicy');
      expect(sent).toContain('$wantPolicy -notmatch "^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,250}\\.[A-Za-z]{2,24}$"');
      // Nothing may close the script's single-quoted bash string early.
      expect(sent).not.toMatch(/someone@example\.org/);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('gives Windows an empty account when none was asked for, so the worker has no sign-in policy', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'placeholder-token\n');
      expect(far.read('identity-seen')).toBe('');
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('starts no worker for a port with no running copy, or on a computer with no Windows side', () => {
    const far = farWithWindows();
    const none = farWithWindows(false);
    try {
      expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID], 'token\n').stdout).toContain('"reason":"there is no running Harness copy');
      none.copy(9444, '/tmp/aio-lt-w');
      expect(none.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID], 'token\n').stdout).toContain('"reason":"this computer has no Windows side');
      expect(none.run(['devapp-worker-stop', '9444']).stdout).toContain('"status":"none"');
      expect(far.read('calls.log')).toBe('');
      expect(existsSync(join(none.base, 'devapps/apps/9444/winworker'))).toBe(false);
    } finally {
      far.endAll();
      none.endAll();
    }
  }, LIMIT);

  it('starts no worker when nothing listens on the coordinator port, saying the copy needs a restart', async () => {
    const far = farWithWindows();
    // Nothing listens on it, as when a running copy was told to use it.
    const port = String(await freePort());
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      const started = far.run(['devapp-worker-start', '9444', port, WORKER_START_ID], 'token\n');
      expect(started.stdout).toContain(`"reason":"nothing listens on port ${port} here`);
      expect(started.stdout).toContain('restart the copy');
      expect(far.read('calls.log')).toBe('');
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('passes the token to Windows through the environment only, and leaves no script behind', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      const started = far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'placeholder-token\n');
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
      expect(far.read('token-seen')).toBe('placeholder-token');
      expect(far.read('wslenv-seen')).toContain('AIO_WORKER_TOKEN');
      expect(far.read('calls.log')).not.toContain('placeholder-token');
      expect(far.read('calls.log')).toContain(`-Action start -Port 9444 -CoordinatorPort ${coordinator}`);
      expect(far.read('temp-during')).toContain('aio-lt-winworker-9444.ps1');
      expect(readdirSync(join(far.mount, 'c/Temp'))).toEqual([]);
      // The copy's mark names the start that made its worker, so the copy's stop takes down only that start's worker.
      expect(readFileSync(join(dir, 'winworker'), 'utf8').trim()).toBe(`${coordinator} ${WORKER_START_ID}`);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('says so when Windows gives no answer, keeping the mark so the copy\'s stop still cleans up', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('silent');
      expect(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n').stdout).toContain('"reason":"the Windows side gave no answer"');
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('removes a worker whose start runs past its bound, and drops the mark once that is confirmed', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang');
      const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      expect(started.stdout, started.stderr).toContain('cut off or ran too long, so it was removed again (cleanup confirmed)');
      expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
      expect(spawnSync('kill', ['-0', far.read('hanging').trim()]).status).not.toBe(0);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('passes on the node and the registration check of the stop that undid a start past its bound, and claims no clean undo when the real entries changed', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang-relay-changed');
      const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      const line = started.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop();
      expect(line, started.stderr).toBeDefined();
      expect(JSON.parse(line!.slice('AIO_REMOTE_RESULT '.length))).toEqual({
        status: 'failed', reason: 'the worker\'s start was cut off or ran too long, so it was removed again',
        processGone: true, folderGone: true, nodeId: far.given()[0], installedRelayUnchanged: false,
      });
      // The processes and the folder are gone, so the marks go too; the node is the caller's to revoke.
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('says the real entries changed again at the next stop when nobody heard the cut-off start\'s answer, and only until that is heard', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang-relay-once');
      // The caller has gone: the answer cannot be written anywhere (stdout closed), as after a dropped connection.
      const lost = spawnSync('bash', ['-c', `bash "$1" devapp-worker-start 9444 "$2" "$3" >&-`, 'start', join(far.base, 'remote-run.sh'), coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      expect(far.read('calls.log'), lost.stderr).toContain('-Action stop -Port 9444');
      // The undoing stop found the change and removed the folder with the record it compared against; Windows can now only say "unknown".
      const stopOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
      const told = far.run(['devapp-worker-stop', '9444']);
      expect(stopOf(told)).toMatchObject({ status: 'stopped', nodeId: far.given()[0], installedRelayUnchanged: false });
      // Heard once, it is not said again.
      expect(stopOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({ status: 'stopped', installedRelayUnchanged: null });
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('names the earlier worker a start past its bound had replaced, so the caller revokes it, and keeps naming it until the copy goes', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-cut');
      // The first worker comes up and answers; its node is saved beside the lock.
      expect(answerOf(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n'))).toMatchObject({ status: 'ready', nodeId: far.given()[0] });
      expect(existsSync(join(far.base, 'devapps/winworker-9444.starting'))).toBe(false);
      // The second start ends it, makes another worker (aaaa...) and is cut off before Windows answers.
      const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      expect(answerOf(started), started.stderr).toEqual({
        status: 'failed', reason: 'the worker\'s start was cut off or ran too long, so it was removed again (cleanup confirmed here; the node of the earlier worker it replaced is still the copy\'s to revoke)',
        processGone: true, folderGone: true, nodeId: far.given()[1], installedRelayUnchanged: true, replacedNodeIds: [far.given()[0]],
      });
      // A written answer may still be lost on its way, so every later stop names it again until the copy goes.
      expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({ replacedNodeIds: [far.given()[0]] });
      far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(existsSync(join(far.base, 'devapps/winworker-9444.replaced'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('names the earlier worker a cut-off start had replaced at the next stops when nobody heard that start\'s answer', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-cut');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      // The caller has gone: the cut-off start's answer cannot be written anywhere, as after a dropped connection.
      const lost = spawnSync('bash', ['-c', `bash "$1" devapp-worker-start 9444 "$2" "$3" >&-`, 'start', join(far.base, 'remote-run.sh'), coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      expect(far.read('calls.log'), lost.stderr).toContain('-Action stop -Port 9444');
      expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({
        status: 'stopped', nodeId: far.given()[1], replacedNodeIds: [far.given()[0]],
      });
      // That stop's answer can be lost after it was written too, so the next one names it again.
      expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({ replacedNodeIds: [far.given()[0]] });
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('names the earlier worker a ready start replaced at every later stop, because an answer written here can still be lost on its way', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-ready');
      // The start's answer is written whole (here it is read and then dropped, as when the connection fails after the write).
      expect(answerOf(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n'))).toMatchObject({
        status: 'ready', nodeId: far.given()[0], replacedNodeIds: ['cccccccc-1111-4222-8333-dddddddddddd'],
      });
      // The stop that undoes the start (the caller heard nothing) names both nodes, and so does the stop after it.
      for (let stop = 0; stop < 2; stop += 1) {
        expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({
          status: 'stopped', nodeId: far.given()[0], replacedNodeIds: ['cccccccc-1111-4222-8333-dddddddddddd'],
        });
      }
      // It goes with the copy, so a later copy on this port never inherits it.
      far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(existsSync(join(far.base, 'devapps/winworker-9444.replaced'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('keeps every earlier worker\'s node when a later start replaces the worker an earlier start had made', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-twice');
      // The first start ends cccc... to make aaaa..., the second ends aaaa... to make eeee...; either answer may have been lost.
      expect(answerOf(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n'))).toMatchObject({ status: 'ready', replacedNodeIds: [REPLACED_FIRST] });
      expect(answerOf(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n'))).toMatchObject({
        status: 'ready', nodeId: far.given()[1], replacedNodeIds: [REPLACED_FIRST, far.given()[0]],
      });
      expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({ status: 'stopped', nodeId: far.given()[1], replacedNodeIds: [REPLACED_FIRST, far.given()[0]] });
      far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(existsSync(join(far.base, 'devapps/winworker-9444.replaced'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  // The start's lock holder ended (as by a signal) at the two ends of the stretch where it writes down what Windows answered:
  // just after the answer arrived, with nothing written yet, and just after its start mark went, with everything written.
  for (const [where, from, to] of [
    ['just after Windows answered', '    result="$(winworker_ps "$action" "$port")"\n  fi\n  case "$action" in\n', '    result="$(winworker_ps "$action" "$port")"\n  fi\n  kill -TERM $$\n  case "$action" in\n'],
    ['just after its start mark went', '    rm -f -- "$starting"\n  fi\n', '    rm -f -- "$starting"\n    kill -TERM $$\n  fi\n'],
  ] as const) {
    it(`keeps the earlier worker's node when the start is ended ${where}`, async () => {
      const far = farWithWindows();
      const coordinator = await far.listen();
      const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
      try {
        far.copy(9444, '/tmp/aio-lt-w');
        far.scenario('replace-twice');
        const script = readFileSync(join(far.base, 'remote-run.sh'), 'utf8');
        expect(script.split(from)).toHaveLength(2);
        writeFileSync(join(far.base, 'remote-run-ended.sh'), script.replace(from, () => to));
        mkdirSync(join(far.base, 'devapps'), { recursive: true });
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), `${REPLACED_FIRST}\n`);
        // Windows ends cccc... and makes aaaa..., and this script is ended before it can answer.
        const ended = spawnSync('bash', [join(far.base, 'remote-run-ended.sh'), 'devapp-worker-do', 'start', '9444', WORKER_START_ID, coordinator], {
          input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount },
        });
        expect([143, 'SIGTERM'], ended.stderr).toContain(ended.signal ?? ended.status);
        expect(ended.stdout).not.toContain('AIO_REMOTE_RESULT');
        // A later start (nobody stopped in between) ends aaaa... to make eeee...; it and the stops after it name both earlier nodes.
        const later = answerOf(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n'));
        expect(later).toMatchObject({ status: 'ready', nodeId: far.given()[1] });
        expect([...later.replacedNodeIds].sort()).toEqual([far.given()[0], REPLACED_FIRST].sort());
        for (let stop = 0; stop < 2; stop += 1) {
          const stopped = answerOf(far.run(['devapp-worker-stop', '9444']));
          expect(stopped).toMatchObject({ status: 'stopped', nodeId: far.given()[1] });
          expect([...stopped.replacedNodeIds].sort()).toEqual([far.given()[0], REPLACED_FIRST].sort());
        }
      } finally {
        far.endAll();
      }
    }, LIMIT);
  }

  it('keeps the middle worker\'s node when two starts in a row are ended after saving the new node and before listing the old one', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-twice');
      const script = readFileSync(join(far.base, 'remote-run.sh'), 'utf8');
      const from = '  [ -z "$id" ] || printf \'%s\\n\' "$id" > "$file"\n';
      expect(script.split(from)).toHaveLength(2);
      writeFileSync(join(far.base, 'remote-run-ended.sh'), script.replace(from, () => `${from}  kill -TERM $$\n`));
      mkdirSync(join(far.base, 'devapps'), { recursive: true });
      writeFileSync(join(far.base, 'devapps/winworker-9444.node'), `${REPLACED_FIRST}\n`);
      // cccc... -> aaaa..., then aaaa... -> eeee...: each start saves its new node and is ended before it lists the one it ended.
      for (let start = 0; start < 2; start += 1) {
        const ended = spawnSync('bash', [join(far.base, 'remote-run-ended.sh'), 'devapp-worker-do', 'start', '9444', WORKER_START_ID, coordinator], {
          input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount },
        });
        expect([143, 'SIGTERM'], ended.stderr).toContain(ended.signal ?? ended.status);
        expect(ended.stdout).not.toContain('AIO_REMOTE_RESULT');
      }
      const stopped = answerOf(far.run(['devapp-worker-stop', '9444']));
      expect(stopped).toMatchObject({ status: 'stopped', nodeId: far.given()[1] });
      expect([...stopped.replacedNodeIds].sort()).toEqual([far.given()[0], REPLACED_FIRST].sort());
      expect(existsSync(join(far.base, 'devapps/winworker-9444.starting'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('names the earlier worker a stop finds after a start that was ended once Windows had answered', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-ready');
      const script = readFileSync(join(far.base, 'remote-run.sh'), 'utf8');
      const from = '    result="$(winworker_ps "$action" "$port")"\n  fi\n  case "$action" in\n';
      expect(script.split(from)).toHaveLength(2);
      writeFileSync(join(far.base, 'remote-run-ended.sh'), script.replace(from, () => '    result="$(winworker_ps "$action" "$port")"\n  fi\n  kill -TERM $$\n  case "$action" in\n'));
      mkdirSync(join(far.base, 'devapps'), { recursive: true });
      writeFileSync(join(far.base, 'devapps/winworker-9444.node'), `${REPLACED_FIRST}\n`);
      const ended = spawnSync('bash', [join(far.base, 'remote-run-ended.sh'), 'devapp-worker-do', 'start', '9444', WORKER_START_ID, coordinator], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount },
      });
      expect([143, 'SIGTERM'], ended.stderr).toContain(ended.signal ?? ended.status);
      // The worker there now is aaaa...; the stop takes cccc..., saved before the start, as the one it replaced.
      expect(answerOf(far.run(['devapp-worker-stop', '9444']))).toMatchObject({ status: 'stopped', nodeId: far.given()[0], replacedNodeIds: [REPLACED_FIRST] });
      expect(existsSync(join(far.base, 'devapps/winworker-9444.starting'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  // The lock holder ended just after Windows answered, before it wrote anything down: Windows has by then removed the worker it
  // ended, and with it the only record there of that worker's node.
  it('names every node when starts and a stop are each ended just after Windows answered', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const answerOf = (ran: { stdout: string }) => JSON.parse(ran.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('replace-twice');
      const script = readFileSync(join(far.base, 'remote-run.sh'), 'utf8');
      const from = '    result="$(winworker_ps "$action" "$port")"\n  fi\n  case "$action" in\n';
      expect(script.split(from)).toHaveLength(2);
      writeFileSync(join(far.base, 'remote-run-ended.sh'), script.replace(from, () => '    result="$(winworker_ps "$action" "$port")"\n  fi\n  kill -TERM $$\n  case "$action" in\n'));
      mkdirSync(join(far.base, 'devapps'), { recursive: true });
      writeFileSync(join(far.base, 'devapps/winworker-9444.node'), `${REPLACED_FIRST}\n`);
      const ended = (action: string) => {
        const ran = spawnSync('bash', [join(far.base, 'remote-run-ended.sh'), 'devapp-worker-do', action, '9444', WORKER_START_ID, ...(action === 'start' ? [coordinator] : [])], {
          input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount },
        });
        expect([143, 'SIGTERM'], ran.stderr).toContain(ran.signal ?? ran.status);
        expect(ran.stdout).not.toContain('AIO_REMOTE_RESULT');
      };
      // cccc... -> the first start's node -> the second start's node, neither answer written down.
      ended('start');
      ended('start');
      const [first, second] = far.given();
      expect(far.read('fixture-node').trim()).toBe(second);
      const stopped = answerOf(far.run(['devapp-worker-stop', '9444']));
      expect(stopped).toMatchObject({ status: 'stopped', processGone: true, folderGone: true, nodeId: second });
      expect([...stopped.replacedNodeIds].sort()).toEqual([REPLACED_FIRST, first].sort());
      // A third start, and then a stop that is ended once Windows has removed that start's worker: the next stop still names it.
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      ended('start');
      const fourth = far.given()[3]!;
      ended('stop');
      expect(existsSync(join(far.mount, 'fixture-node'))).toBe(false);
      const retried = answerOf(far.run(['devapp-worker-stop', '9444']));
      expect(retried).toMatchObject({ status: 'stopped', processGone: true, folderGone: true, nodeId: fourth });
      expect(retried.replacedNodeIds).toContain(far.given()[2]);
      expect(existsSync(join(far.base, 'devapps/winworker-9444.starting'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('keeps the mark and says so when the stop that undid a start past its bound cannot confirm the worker gone', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang-unclean');
      const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator, WORKER_START_ID], {
        input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
      });
      const line = started.stdout.split('\n').filter(row => row.startsWith('AIO_REMOTE_RESULT ')).pop();
      expect(line, started.stderr).toBeDefined();
      expect(JSON.parse(line!.slice('AIO_REMOTE_RESULT '.length))).toEqual({
        status: 'failed', reason: 'the worker\'s start was cut off or ran too long, and it could not be confirmed removed',
        processGone: false, folderGone: true, nodeId: far.given()[0], installedRelayUnchanged: null,
      });
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('removes a worker when the start is cut off by a signal, as a dropped connection does', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang');
      const child = spawn('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator, WORKER_START_ID], {
        env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', chunk => { out += String(chunk); });
      child.stdin.end('token\n');
      for (let tries = 0; tries < 100 && !existsSync(join(far.mount, 'hanging')); tries += 1) await new Promise(resolve => setTimeout(resolve, 100));
      expect(existsSync(join(far.mount, 'hanging'))).toBe(true);
      child.kill('SIGTERM');
      await new Promise<void>(resolve => child.once('exit', () => resolve()));
      expect(out).toContain('cut off or ran too long, so it was removed again (cleanup confirmed)');
      expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
      expect(spawnSync('kill', ['-0', far.read('hanging').trim()]).status).not.toBe(0);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('stops the worker and forgets it, and says plainly when it could not be confirmed gone', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      expect(far.run(['devapp-status']).stdout).toContain('with a disposable Windows worker');
      const stopped = far.run(['devapp-worker-stop', '9444']);
      expect(stopped.stdout).toContain('"status":"stopped","processGone":true,"folderGone":true');
      expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
      far.scenario('unclean');
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"processGone":false');
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('stops only the worker of the start a stop names, and leaves another start\'s alone, marks and all', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      expect(readFileSync(join(far.base, 'devapps/winworker-9444.worker'), 'utf8')).toBe(`${WORKER_START_ID}\n`);
      const left = far.run(['devapp-worker-stop', '9444', JOB2]);
      // It names the start whose worker it left, so the caller can tell whether that is an earlier start of its own.
      expect(left.stdout).toContain(`"status":"left","reason":"the worker on that port is another start's, so it was left alone","worker":"${WORKER_START_ID}"`);
      expect(far.read('calls.log')).not.toContain('-Action stop');
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
      expect(far.run(['devapp-worker-stop', '9444', WORKER_START_ID]).stdout).toContain('"status":"stopped","processGone":true,"folderGone":true');
      expect(existsSync(join(far.base, 'devapps/winworker-9444.worker'))).toBe(false);
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
      // With that start's worker gone, a stop naming it finds none, and asks Windows nothing.
      const calls = far.read('calls.log');
      expect(far.run(['devapp-worker-stop', '9444', WORKER_START_ID]).stdout).toContain('"status":"none"');
      expect(far.read('calls.log')).toBe(calls);
      expect(far.run(['devapp-worker-stop', '9444', 'not-a-worker-id']).status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', coordinator, 'not-a-worker-id'], 'token\n').status).toBe(4);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('remembers the worker\'s node id past its folder, so a later stop can still name the node to revoke', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('node-once');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"nodeId":"aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"');
      // The folder is gone now: Windows has no config left to read, but the id was kept here.
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"nodeId":"aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"');
      expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
      // It goes with the copy, so a later copy on this port never inherits it.
      far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('takes the worker down with its copy, however the copy is stopped', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      const stopped = far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(stopped.stdout).toContain('stopped the disposable Windows worker for the copy on port 9444');
      expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
      expect(existsSync(dir)).toBe(false);
      expect(await far.exits(far.standIns[0])).toBe(true);
      // A copy without a worker asks nothing of Windows.
      const other = far.copy(9445, '/tmp/aio-lt-x');
      const callsBefore = far.read('calls.log');
      expect(far.run(['devapp-stop', '9445', copyJob(far.base, 9445)]).stdout).not.toContain('Windows worker');
      expect(far.read('calls.log')).toBe(callsBefore);
      expect(existsSync(other)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('keeps the copy\'s mark when a stop leaves the worker\'s registry entry, so the copy\'s stop and then the tidy try again', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const marker = join(far.base, 'devapps/winworker-9444.remote');
    const stops = () => far.read('calls.log').split('\n').filter(line => line.includes('-Action stop -Port 9444')).length;
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      // The verifier's case: processes gone, but the folder (and with it the worker's own registry entry) is not.
      far.scenario('registry-left');
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"registryGone":false');
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
      expect(existsSync(marker)).toBe(false);
      // The copy's own stop therefore asks Windows again; still not confirmed, the copy goes but a mark is left for the tidy.
      const copyStopped = far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(copyStopped.stdout).toContain('could not be confirmed stopped (the next start here tries again)');
      expect(stops()).toBe(2);
      expect(existsSync(dir)).toBe(false);
      const [at, kind] = readFileSync(marker, 'utf8').trim().split(' ');
      expect(Number(at)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) - 14400);
      expect(kind).toBe('copy-stopped');
      expect(far.run(['devapp-status']).stdout).toContain('for the copy on port 9444, which has stopped, could not be confirmed removed: the next start here tries again');
      // The next start's tidy tries the stop at once (the mark is a lifetime old), keeps the mark while that still fails, and drops it when it works.
      far.copy(9446, '/tmp/aio-lt-other');
      far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
      expect(stops()).toBe(3);
      expect(existsSync(marker)).toBe(true);
      far.scenario('pass');
      far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
      expect(stops()).toBe(4);
      expect(existsSync(marker)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('leaves the retry mark when PowerShell cannot be reached as the copy goes, and the tidy stops the worker once it can', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const marker = join(far.base, 'devapps/winworker-9444.remote');
    const powershell = join(far.mount, 'c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe');
    const stops = () => far.read('calls.log').split('\n').filter(line => line.includes('-Action stop -Port 9444')).length;
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
      // The verifier's case: PowerShell is briefly out of reach as the copy stops, so the copy's own mark goes with its folder.
      chmodSync(powershell, 0o644);
      const copyStopped = far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]);
      expect(copyStopped.stdout).toContain('could not be confirmed stopped (the next start here tries again): there is no Windows side to reach here just now');
      expect(existsSync(dir)).toBe(false);
      expect(stops()).toBe(0);
      expect(readFileSync(marker, 'utf8').trim().split(' ')[1]).toBe('copy-stopped');
      // A tidy while PowerShell is still out of reach keeps the mark; once it is back, the tidy stops the worker and drops it.
      far.copy(9446, '/tmp/aio-lt-other');
      far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
      expect(existsSync(marker)).toBe(true);
      chmodSync(powershell, 0o755);
      far.scenario('pass');
      far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
      expect(stops()).toBe(1);
      expect(existsSync(marker)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('drops the copy\'s mark only on a clean stop, and never lets a mark an earlier copy on that port left stop a new worker', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    const marker = join(far.base, 'devapps/winworker-9444.remote');
    const stops = () => far.read('calls.log').split('\n').filter(line => line.includes('-Action stop -Port 9444')).length;
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      // An earlier copy's retry mark: it names that copy's start (here one from before starts had ids), not this one.
      writeFileSync(marker, `${Math.floor(Date.now() / 1000) - 5 * 3600} copy-stopped\n`);
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      expect(existsSync(join(dir, 'winworker'))).toBe(true);
      // The next start's tidy finds the port's worker is this start's, so it stops nothing and drops the earlier mark.
      far.copy(9446, '/tmp/aio-lt-other');
      far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
      expect(stops()).toBe(0);
      expect(existsSync(marker)).toBe(false);
      far.scenario('pass');
      far.run(['devapp-worker-stop', '9444']);
      expect(existsSync(join(dir, 'winworker'))).toBe(false);
      // A clean copy stop leaves no mark.
      expect(far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]).stdout).not.toContain('Windows worker');
      expect(existsSync(marker)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('reports a worker it could not stop when the copy goes, and removes the copy anyway', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
      far.scenario('unclean');
      expect(far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]).stdout).toContain('could not be confirmed stopped');
      expect(existsSync(dir)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  // The Windows script runs only on Windows, so where a real PowerShell is reachable (the PC's Linux space) its syntax is
  // checked for real: a stray quote or bracket would otherwise show only when a worker starts.
  it.skipIf(!existsSync(REAL_POWERSHELL))('writes a Windows worker script that PowerShell parses without errors', () => {
    const text = readFileSync(join(__dirname, 'remote-run.sh'), 'utf8');
    const script = /^WINWORKER_PS='\n([\s\S]*?)\n'$/m.exec(text)?.[1];
    expect(script).toBeTruthy();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'winworker-ps-')));
    temps.push(dir);
    const file = join(dir, 'worker.ps1');
    writeFileSync(file, `${script}\n`);
    const windowsPath = execFileSync('wslpath', ['-w', file], { encoding: 'utf8' }).trim();
    const parsed = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command',
      `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${windowsPath}', [ref]$null, [ref]$errors); if ($errors) { $errors | ForEach-Object { $_.Message + ' at line ' + $_.Extent.StartLineNumber }; exit 1 } else { 'parsed' }`,
    ), { encoding: 'utf8' });
    expect(parsed.stdout.trim(), parsed.stderr).toBe('parsed');
  }, LIMIT);

  describe('a worker for a copy on another computer', () => {
    const TAILNET = '100.101.102.103';
    const MARKER = (far: ReturnType<typeof farWithWindows>, port: number) => join(far.base, `devapps/winworker-${port}.remote`);

    it('names this computer\'s first Tailscale address, and only one in 100.64.0.0/10', async () => {
      const far = farWithWindows();
      const coordinator = await far.listen();
      try {
        far.copy(9444, '/tmp/aio-lt-w');
        const ask = (addresses: string) => far.run(['devapp-coordinator', '9444', coordinator], '', { AIO_TAILNET_ADDRESSES: addresses, AIO_TAILNET_CONNECT_AS: '127.0.0.1' }).stdout;
        expect(ask('192.168.1.4 10.0.0.2 100.63.255.255 100.128.0.1 100.127.255.254 100.64.0.1')).toContain('"status":"listening","address":"100.127.255.254"');
        expect(ask('100.64.0.0')).toContain('"address":"100.64.0.0"');
        for (const none of ['', '192.168.1.4 127.0.0.1 100.63.255.255 100.128.0.1 100.100.100.256 100.100.100.1;id']) {
          expect(ask(none), none).toContain('"reason":"this computer has no Tailscale address');
        }
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('proves the coordinator accepts connections on that address, naming the setting to change when it does not', async () => {
      const far = farWithWindows();
      const port = String(await freePort());
      try {
        far.copy(9444, '/tmp/aio-lt-w');
        const said = far.run(['devapp-coordinator', '9444', port], '', { AIO_TAILNET_ADDRESSES: TAILNET, AIO_TAILNET_CONNECT_AS: '127.0.0.1' }).stdout;
        expect(said).toContain(`"reason":"nothing listens on ${TAILNET} port ${port}:`);
        expect(said).toContain(`save the copy's remote nodes host as ${TAILNET} (or 0.0.0.0)`);
        expect(said).not.toContain('"status":"listening"');
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('answers only for a ready copy here, a coordinator port that is not the installed Harness\'s, and real ports', async () => {
      const far = farWithWindows();
      try {
        const env = { AIO_TAILNET_ADDRESSES: TAILNET, AIO_TAILNET_CONNECT_AS: '127.0.0.1' };
        expect(far.run(['devapp-coordinator', '9444', '49791'], '', env).stdout).toContain('"reason":"there is no running Harness copy on that debugging port here"');
        far.copy(9444, '/tmp/aio-lt-w');
        expect(far.run(['devapp-coordinator', '9444', '4878'], '', env).status).toBe(4);
        expect(far.run(['devapp-coordinator', '80', '49791'], '', env).status).toBe(4);
        expect(far.run(['devapp-coordinator', '9444', 'x'], '', env).status).toBe(4);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('starts a worker for a copy that is not here, at the address given, with no copy marked and a marker of its own', () => {
      const far = farWithWindows();
      try {
        const before = Math.floor(Date.now() / 1000);
        const started = far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'placeholder-token\n');
        expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
        const calls = far.read('calls.log');
        expect(calls).toContain(`-Action start -Port 9444 -CoordinatorPort 49791 -LinuxAddress none -CoordinatorHost ${TAILNET}`);
        expect(far.read('token-seen')).toBe('placeholder-token');
        expect(far.read('identity-seen')).toBe('');
        expect(calls).not.toContain('placeholder-token');
        const [at, address, worker] = readFileSync(MARKER(far, 9444), 'utf8').trim().split(' ');
        expect(Number(at)).toBeGreaterThanOrEqual(before);
        expect(address).toBe(TAILNET);
        expect(worker).toBe(WORKER_START_ID);
        expect(existsSync(join(far.base, 'devapps/apps/9444'))).toBe(false);
        // The PC's own copies are untouched, and status says what the worker is for.
        expect(far.run(['devapp-status']).stdout).toMatch(/a disposable Windows worker here for the copy on port 9444 on another computer, stops by itself at \d\d:\d\d/);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('takes the Codex sign-in account with an address, and sends the address on to Windows for the range to be checked again', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, 'someone@example.org', TAILNET], 'token\n');
        expect(far.read('identity-seen')).toBe('someone@example.org');
        const sent = far.read('script-seen');
        expect(sent).toContain('[string]$CoordinatorHost = "none"');
        expect(sent).toContain('$parsedHost.GetAddressBytes()[0] -ne 100 -or $parsedHost.GetAddressBytes()[1] -lt 64 -or $parsedHost.GetAddressBytes()[1] -gt 127');
        expect(sent).toContain('if ($remoteHost) { $tried = @($CoordinatorHost) }');
        expect(sent).toContain('$existing.coordinatorUrl -ceq "${scheme}://${CoordinatorHost}:$CoordinatorPort"');
        expect(sent).toContain('$scheme = if ($wantTls) { "wss" } else { "ws" }');
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('refuses an address outside 100.64.0.0/10 before touching Windows', () => {
      const far = farWithWindows();
      try {
        for (const bad of ['192.168.1.5', '10.0.0.1', '127.0.0.1', '100.63.0.1', '100.128.0.1', '100.100.100.256', '100.100.100.100;id', '100.64.0', 'localhost', '0.0.0.0']) {
          expect(far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', bad], 'token\n').status, bad).toBe(4);
        }
        expect(far.read('calls.log')).toBe('');
        expect(existsSync(MARKER(far, 9444))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('has no Windows side to start on, and says so without leaving a marker', () => {
      const none = farWithWindows(false);
      try {
        expect(none.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'token\n').stdout).toContain('"reason":"this computer has no Windows side');
        expect(existsSync(MARKER(none, 9444))).toBe(false);
      } finally {
        none.endAll();
      }
    }, LIMIT);

    it('drops the marker when the worker is confirmed gone, and keeps it when that could not be confirmed', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'token\n');
        far.scenario('unclean');
        expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"processGone":false');
        expect(existsSync(MARKER(far, 9444))).toBe(true);
        far.scenario('pass');
        expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"processGone":true,"folderGone":true');
        expect(existsSync(MARKER(far, 9444))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('removes the marker of a start that was cut off once the worker is confirmed removed', () => {
      const far = farWithWindows();
      try {
        far.scenario('hang');
        const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], {
          input: 'token\n', encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: far.mount, AIO_WINWORKER_START_SECONDS: '1' },
        });
        expect(started.stdout, started.stderr).toContain('cut off or ran too long, so it was removed again (cleanup confirmed)');
        expect(existsSync(MARKER(far, 9444))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('has the next start here stop a worker past the standard limit, and leave a younger one alone', () => {
      const far = farWithWindows();
      try {
        // Two workers for copies elsewhere: one made five hours ago (past the 4 hour limit), one an hour ago.
        far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'token\n');
        far.run(['devapp-worker-start', '9445', '49791', WORKER_START_ID, '-', TAILNET], 'token\n');
        const now = Math.floor(Date.now() / 1000);
        writeFileSync(MARKER(far, 9444), `${now - 5 * 3600} ${TAILNET} ${WORKER_START_ID}\n`);
        writeFileSync(MARKER(far, 9445), `${now - 3600} ${TAILNET} ${WORKER_START_ID}\n`);
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        // A start that ends at once as another live test's copy holds the port, after its tidy.
        far.copy(9446, '/tmp/aio-lt-other');
        expect(far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount }).stdout).toContain('"status":"taken"');
        const stops = far.read('calls.log').split('\n').filter(line => line.includes('-Action stop'));
        expect(stops).toHaveLength(1);
        expect(stops[0]).toContain('-Port 9444 ');
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(false);
        expect(existsSync(MARKER(far, 9445))).toBe(true);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('keeps the marker of a worker past its limit that could not be confirmed stopped, to be tried again', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'token\n');
        writeFileSync(MARKER(far, 9444), `${Math.floor(Date.now() / 1000) - 5 * 3600} ${TAILNET} ${WORKER_START_ID}\n`);
        far.scenario('unclean');
        far.copy(9446, '/tmp/aio-lt-other');
        far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
        expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
        expect(existsSync(MARKER(far, 9444))).toBe(true);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    // Two copies on one port number, one here and one elsewhere, each with a worker start of its own.
    const OTHER_START_ID = '0123456789abcdef'.repeat(2);
    const stopCalls = (far: ReturnType<typeof farWithWindows>) => far.read('calls.log').split('\n').filter(line => line.includes('-Action stop')).length;
    const workerMark = (far: ReturnType<typeof farWithWindows>) => join(far.base, 'devapps/winworker-9444.worker');

    it('leaves a replacement worker made for a copy elsewhere running when the copy here that the port\'s first worker was made for stops', async () => {
      const far = farWithWindows();
      const coordinator = await far.listen();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-w');
        writeFileSync(join(dir, 'job'), `${JOB}\n`);
        expect(far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n').stdout).toContain('"status":"ready"');
        // The worker for a copy on another computer replaces the one on the port.
        expect(far.run(['devapp-worker-start', '9444', '49791', OTHER_START_ID, '-', TAILNET], 'token\n').stdout).toContain('"status":"ready"');
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        const stopped = far.run(['devapp-stop', '9444', JOB]);
        expect(stopped.stdout).toContain('stopped the Harness copy on port 9444');
        expect(stopped.stdout).toContain('left the disposable Windows worker on port 9444 running: it is another start\'s now');
        expect(stopCalls(far)).toBe(0);
        expect(existsSync(dir)).toBe(false);
        // Every mark of the replacement stays: its id, the tidy's marker and its node id.
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
        expect(readFileSync(MARKER(far, 9444), 'utf8')).toContain(` ${OTHER_START_ID}`);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
        expect(far.run(['devapp-worker-stop', '9444', OTHER_START_ID]).stdout).toContain('"status":"stopped","processGone":true,"folderGone":true');
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        expect(existsSync(workerMark(far))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('has a copy here take down its own worker by the start it records, and with it every mark of that worker', async () => {
      const far = farWithWindows();
      const coordinator = await far.listen();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-w');
        far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        expect(far.run(['devapp-stop', '9444', copyJob(far.base, 9444)]).stdout).toContain('stopped the disposable Windows worker for the copy on port 9444');
        expect(stopCalls(far)).toBe(1);
        expect(existsSync(dir)).toBe(false);
        expect(existsSync(workerMark(far))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('keeps a replacement worker\'s marks when an older start\'s stop, or its cut-off clean-up, comes after the replacement is ready', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', WORKER_START_ID, '-', TAILNET], 'token\n');
        expect(far.run(['devapp-worker-start', '9444', '49791', OTHER_START_ID, '-', TAILNET], 'token\n').stdout).toContain('"status":"ready"');
        const marker = readFileSync(MARKER(far, 9444), 'utf8');
        expect(marker).toContain(` ${OTHER_START_ID}`);
        // The older start's stop, and the same stop as a cut-off start's clean-up runs it under the lock.
        expect(far.run(['devapp-worker-stop', '9444', WORKER_START_ID]).stdout).toContain(`"status":"left"`);
        expect(far.run(['devapp-worker-do', 'stop', '9444', WORKER_START_ID]).stdout).toContain(`"worker":"${OTHER_START_ID}"`);
        expect(stopCalls(far)).toBe(0);
        expect(readFileSync(MARKER(far, 9444), 'utf8')).toBe(marker);
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('has the tidy stop only the worker of the start its marker names, and drop a marker whose worker was replaced', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', OTHER_START_ID, '-', TAILNET], 'token\n');
        const old = Math.floor(Date.now() / 1000) - 5 * 3600;
        // A marker past its time that names an earlier start, whose worker the running one replaced.
        writeFileSync(MARKER(far, 9444), `${old} ${TAILNET} ${WORKER_START_ID}\n`);
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        far.copy(9446, '/tmp/aio-lt-other');
        far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
        expect(stopCalls(far)).toBe(0);
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
        // A marker from before starts had ids is stopped by port only while no start is recorded there.
        writeFileSync(MARKER(far, 9444), `${old} ${TAILNET}\n`);
        far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
        expect(stopCalls(far)).toBe(0);
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        rmSync(workerMark(far));
        writeFileSync(MARKER(far, 9444), `${old} ${TAILNET}\n`);
        far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
        expect(stopCalls(far)).toBe(1);
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    // What the tidy and a copy's stop run once they hold the worker's lock: the mark is read there, not before, so a start
    // or stop that changed it while they waited is what they see.
    it('has the tidy judge the marker it finds under the lock, so a replacement start made after the tidy looked is left running', () => {
      const far = farWithWindows();
      try {
        // The tidy saw an expired marker of an earlier start; before it got the lock a new start replaced worker and marker.
        far.run(['devapp-worker-start', '9444', '49791', OTHER_START_ID, '-', TAILNET], 'token\n');
        const fresh = readFileSync(MARKER(far, 9444), 'utf8');
        const tidy = () => far.run(['devapp-worker-do', 'stop', '9444', 'expired-remote', 'forget-node']);
        expect(tidy().stdout).toContain('"status":"kept"');
        expect(stopCalls(far)).toBe(0);
        expect(readFileSync(MARKER(far, 9444), 'utf8')).toBe(fresh);
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
        // The marker gone meanwhile (its worker was stopped): nothing to judge, so nothing is stopped or removed.
        rmSync(MARKER(far, 9444));
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        expect(tidy().stdout).toContain('"status":"none"');
        expect(stopCalls(far)).toBe(0);
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
        // Past its limit when the lock is held, the start its marker names is stopped, with every mark.
        writeFileSync(MARKER(far, 9444), `${Math.floor(Date.now() / 1000) - 5 * 3600} ${TAILNET} ${OTHER_START_ID}\n`);
        expect(tidy().stdout).toContain('"status":"stopped","processGone":true,"folderGone":true');
        expect(stopCalls(far)).toBe(1);
        expect(existsSync(MARKER(far, 9444))).toBe(false);
        expect(existsSync(workerMark(far))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(false);
      } finally {
        far.endAll();
      }
    }, LIMIT);

    it('has a copy\'s stop leave the worker alone when the copy\'s mark is gone by the time it holds the lock', async () => {
      const far = farWithWindows();
      const coordinator = await far.listen();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-w');
        far.run(['devapp-worker-start', '9444', coordinator, WORKER_START_ID], 'token\n');
        expect(existsSync(join(dir, 'winworker'))).toBe(true);
        // While the copy's stop waited: a worker-stop took the copy's worker down with its mark, and a worker for a copy
        // elsewhere started on the same port.
        expect(far.run(['devapp-worker-stop', '9444', WORKER_START_ID]).stdout).toContain('"status":"stopped"');
        expect(existsSync(join(dir, 'winworker'))).toBe(false);
        far.run(['devapp-worker-start', '9444', '49791', OTHER_START_ID, '-', TAILNET], 'token\n');
        writeFileSync(join(far.base, 'devapps/winworker-9444.node'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
        const marker = readFileSync(MARKER(far, 9444), 'utf8');
        expect(far.run(['devapp-worker-do', 'stop', '9444', 'copy-mark', 'forget-node']).stdout).toContain('"status":"none"');
        expect(stopCalls(far)).toBe(1);
        expect(readFileSync(workerMark(far), 'utf8')).toBe(`${OTHER_START_ID}\n`);
        expect(readFileSync(MARKER(far, 9444), 'utf8')).toBe(marker);
        expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
      } finally {
        far.endAll();
      }
    }, LIMIT);
  });

  describe('devapp-reopen', () => {
    const run = (far: ReturnType<typeof farWithCopies>, args: string[]) => spawnSync('bash', [join(far.base, 'remote-run.sh'), ...args], { encoding: 'utf8' });

    it('marks only a live copy on that port, and only on a Mac', () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-mine');
        const job = far.standIns[far.standIns.length - 1];
        for (let tries = 0; tries < 100; tries += 1) {
          if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
          spawnSync('sleep', ['0.1']);
        }
        const asked = run(far, ['devapp-reopen', '9444']);
        expect(asked.status).toBe(0);
        if (process.platform === 'darwin') {
          expect(asked.stdout).toContain('AIO_REMOTE_RESULT {"status":"armed","reason":""}');
          expect(existsSync(join(dir, 'reopen'))).toBe(true);
        } else {
          expect(asked.stdout).toContain('"status":"refused"');
          expect(existsSync(join(dir, 'reopen'))).toBe(false);
        }
        const none = run(far, ['devapp-reopen', '9445']);
        expect(none.stdout).toContain('AIO_REMOTE_RESULT {"status":"none","reason":"no live copy is on that port"}');
        expect(existsSync(join(far.base, 'devapps/apps/9445/reopen'))).toBe(false);
      } finally { far.endAll(); }
    }, LIMIT);
  });

  describe('devapp-extend', () => {
    const HOUR = 3600;
    const run = (far: ReturnType<typeof farWithCopies>, args: string[]) => spawnSync('bash', [join(far.base, 'remote-run.sh'), ...args], { encoding: 'utf8' });
    const endsAt = (far: ReturnType<typeof farWithCopies>, port: number) => {
      const line = run(far, ['devapp-status']).stdout.split('\n').find(row => row.startsWith(`port ${port}:`)) ?? '';
      return /stops by itself at (\d\d:\d\d)/.exec(line)?.[1];
    };
    /** The clock time `seconds` after `startedAt`, as the status prints it, give or take the minute the test took. */
    const clock = (startedAt: number, seconds: number) => [0, 60, -60].map((slip) => {
      const at = new Date((startedAt + seconds + slip) * 1000);
      return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    });
    /** A live copy whose job writes the marker a current job does, so its time can be extended. */
    const extendable = (far: ReturnType<typeof farWithCopies>, port: number, data: string, startedHoursAgo = 0) => {
      const dir = far.copy(port, data);
      // A stand-in job is only a copy's once ps shows its name, which a Mac takes a moment to do after the spawn.
      const job = far.standIns[far.standIns.length - 1];
      for (let tries = 0; tries < 100; tries += 1) {
        if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
        spawnSync('sleep', ['0.1']);
      }
      writeFileSync(join(dir, 'extendable'), '');
      const startedAt = Math.floor(Date.now() / 1000) - startedHoursAgo * HOUR;
      writeFileSync(join(dir, 'started'), `${startedAt}\n`);
      return { dir, startedAt };
    };

    it('moves only that port\'s copy\'s time limit, and the status shows it', () => {
      const far = farWithCopies();
      try {
        const mine = extendable(far, 9444, '/tmp/aio-lt-mine');
        const other = extendable(far, 9445, '/tmp/aio-lt-other');
        expect(clock(mine.startedAt, 4 * HOUR)).toContain(endsAt(far, 9444));
        const done = run(far, ['devapp-extend', '9444', '10']);
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('AIO_REMOTE_RESULT {"status":"extended","reason":""}');
        const lifetime = Number(readFileSync(join(mine.dir, 'lifetime'), 'utf8'));
        expect(lifetime).toBeGreaterThanOrEqual(10 * HOUR);
        expect(lifetime).toBeLessThan(10 * HOUR + 120);
        expect(clock(mine.startedAt, 10 * HOUR)).toContain(endsAt(far, 9444));
        // The other copy keeps the standard four hours, and nothing was left half-written.
        expect(existsSync(join(other.dir, 'lifetime'))).toBe(false);
        expect(clock(other.startedAt, 4 * HOUR)).toContain(endsAt(far, 9445));
        expect(existsSync(join(mine.dir, 'lifetime.tmp'))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/start.lock'))).toBe(false);
        expect(far.standIns.every(job => job.exitCode === null && job.signalCode === null)).toBe(true);
      } finally { far.endAll(); }
    }, LIMIT);

    it('never shortens a copy\'s time, and can be asked again to go further', () => {
      const far = farWithCopies();
      try {
        const { dir } = extendable(far, 9444, '/tmp/aio-lt-mine');
        run(far, ['devapp-extend', '9444', '10']);
        const first = readFileSync(join(dir, 'lifetime'), 'utf8');
        expect(run(far, ['devapp-extend', '9444', '2']).stdout).toContain('"status":"extended"');
        expect(readFileSync(join(dir, 'lifetime'), 'utf8')).toBe(first);
        run(far, ['devapp-extend', '9444', '12']);
        expect(Number(readFileSync(join(dir, 'lifetime'), 'utf8'))).toBeGreaterThan(Number(first));
      } finally { far.endAll(); }
    }, LIMIT);

    it('refuses a time more than 7 days after the copy started, and changes nothing', () => {
      const far = farWithCopies();
      try {
        const { dir } = extendable(far, 9444, '/tmp/aio-lt-mine', 144);
        const refused = run(far, ['devapp-extend', '9444', '30']);
        expect(refused.stdout).toContain('"status":"refused","reason":"a copy can run for 7 days at most after it started"');
        expect(existsSync(join(dir, 'lifetime'))).toBe(false);
        expect(run(far, ['devapp-extend', '9444', '20']).stdout).toContain('"status":"extended"');
      } finally { far.endAll(); }
    }, LIMIT);

    it('says it failed, and keeps the old time, when the new time cannot be saved', () => {
      const far = farWithCopies();
      try {
        const { dir, startedAt } = extendable(far, 9444, '/tmp/aio-lt-mine');
        // A folder where the temporary record goes makes the write fail, whoever runs the test.
        mkdirSync(join(dir, 'lifetime.tmp'));
        const failed = run(far, ['devapp-extend', '9444', '10']);
        expect(failed.stdout).toContain('"status":"failed","reason":"the new time could not be saved, so the copy keeps its old time"');
        expect(failed.stdout).not.toContain('"status":"extended"');
        expect(existsSync(join(dir, 'lifetime'))).toBe(false);
        expect(existsSync(join(far.base, 'devapps/start.lock'))).toBe(false);
        rmSync(join(dir, 'lifetime.tmp'), { recursive: true });
        expect(clock(startedAt, 4 * HOUR)).toContain(endsAt(far, 9444));
      } finally { far.endAll(); }
    }, LIMIT);

    it('refuses a copy that is not live, one begun by an older script, and an ask that is not whole hours from 1 to 168', () => {
      const far = farWithCopies();
      try {
        const ended = far.copy(9450, '/tmp/aio-lt-ended', false);
        writeFileSync(join(ended, 'extendable'), '');
        expect(run(far, ['devapp-extend', '9450', '5']).stdout).toContain('"status":"none"');
        expect(existsSync(join(ended, 'lifetime'))).toBe(false);
        expect(run(far, ['devapp-extend', '9460', '5']).stdout).toContain('"status":"none"');
        expect(existsSync(join(far.base, 'devapps/apps/9460'))).toBe(false);
        const old = far.copy(9444, '/tmp/aio-lt-old');
        expect(run(far, ['devapp-extend', '9444', '5']).stdout).toContain('started before its time could be extended');
        expect(existsSync(join(old, 'lifetime'))).toBe(false);
        for (const hours of ['0', '169', '05', 'x', '', '1;2']) {
          expect(run(far, ['devapp-extend', '9444', hours]).status).toBe(4);
        }
        expect(run(far, ['devapp-extend', '80', '5']).status).toBe(4);
        expect(run(far, ['devapp-extend']).status).toBe(4);
      } finally { far.endAll(); }
    }, LIMIT);

    it('ignores a lifetime record that is not a whole number of seconds within the limits', () => {
      const far = farWithCopies();
      try {
        const { dir, startedAt } = extendable(far, 9444, '/tmp/aio-lt-mine');
        for (const record of ['abc', '5', '999999', '1234567890123', '-14400', '']) {
          writeFileSync(join(dir, 'lifetime'), `${record}\n`);
          expect(clock(startedAt, 4 * HOUR)).toContain(endsAt(far, 9444));
        }
        writeFileSync(join(dir, 'lifetime'), `${8 * HOUR}\n`);
        expect(clock(startedAt, 8 * HOUR)).toContain(endsAt(far, 9444));
      } finally { far.endAll(); }
    }, LIMIT);

    it('is cleaned up with the copy: stopping removes the record along with the folder', () => {
      const far = farWithCopies();
      try {
        const { dir } = extendable(far, 9444, '/tmp/aio-lt-mine');
        run(far, ['devapp-extend', '9444', '10']);
        expect(existsSync(join(dir, 'lifetime'))).toBe(true);
        expect(run(far, ['devapp-stop', '9444', copyJob(far.base, 9444)]).stdout).toContain('stopped the Harness copy on port 9444');
        expect(existsSync(dir)).toBe(false);
      } finally { far.endAll(); }
    }, LIMIT);
  });

  it('leaves a live copy for another data folder alone, saying the port is taken', () => {
    const far = farWithCopies();
    try {
      far.copy(9444, '/tmp/aio-lt-theirs');
      const started = far.start(9444, '/tmp/aio-lt-mine');
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"taken"');
      expect(far.standIns[0].exitCode).toBeNull();
      expect(far.standIns[0].signalCode).toBeNull();
      expect(existsSync(join(far.base, 'devapps/apps/9444'))).toBe(true);
      expect(existsSync(join(far.base, 'devapps/start.lock'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('joins a live copy built from the same files, naming its disposable Windows worker when it has one', () => {
    const far = farWithCopies();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-mine');
      const plain = far.start(9444, '/tmp/aio-lt-mine');
      expect(plain.status).toBe(0);
      expect(plain.stderr).not.toContain('unbound variable');
      expect(plain.stdout).toMatch(/joining the copy already on port 9444; it stops by itself at \d\d:\d\d\n/);
      expect(plain.stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
      writeFileSync(join(dir, 'winworker'), '49791\n');
      const withWorker = far.start(9444, '/tmp/aio-lt-mine');
      expect(withWorker.stderr).not.toContain('unbound variable');
      expect(withWorker.stdout).toMatch(/it stops by itself at \d\d:\d\d, with a disposable Windows worker\n/);
      expect(far.standIns[0].exitCode).toBeNull();
    } finally { far.endAll(); }
  }, LIMIT);

  it('never joins or replaces a profile running in a different package mode', () => {
    const far = farWithCopies();
    try {
      far.copy(9444, '/tmp/aio-lt-mine');
      expect(far.start(9444, '/tmp/aio-lt-mine', 'packaged').stdout).toContain('different package mode');
      expect(far.start(9445, '/tmp/aio-lt-mine', 'packaged').stdout).toContain('different package mode');
      expect(far.standIns[0].exitCode).toBeNull();
      expect(far.standIns[0].signalCode).toBeNull();
      expect(existsSync(join(far.base, 'devapps/apps/9444'))).toBe(true);
    } finally { far.endAll(); }
  }, LIMIT);

  it('is full at three live copies, after removing the folders of copies whose job has ended', () => {
    const far = farWithCopies();
    try {
      far.copy(9441, '/tmp/aio-lt-a');
      far.copy(9442, '/tmp/aio-lt-b');
      far.copy(9443, '/tmp/aio-lt-c');
      const ended = far.copy(9450, '/tmp/aio-lt-ended', false);
      const started = far.start(9444, '/tmp/aio-lt-d');
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"busy"');
      expect(existsSync(ended)).toBe(false);
      expect(existsSync(join(far.base, 'devapps/start.lock'))).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('stops the same data folder\'s earlier copy on another port, as a resumed job has a new port', async () => {
    const far = farWithCopies();
    try {
      const earlier = far.copy(9445, '/tmp/aio-lt-mine');
      far.copy(9441, '/tmp/aio-lt-a');
      far.copy(9442, '/tmp/aio-lt-b');
      const started = far.start(9444, '/tmp/aio-lt-mine');
      // The machine is full only with the copy this start replaces, which goes before it builds.
      expect(started.stdout).not.toContain('"status":"busy"');
      expect(started.stdout).toContain("stopping this data folder's earlier copy on port 9445");
      expect(existsSync(earlier)).toBe(false);
      expect(await far.exits(far.standIns[0])).toBe(true);
    } finally {
      far.endAll();
      far.stop(9444);
    }
  }, LIMIT);

  it('stops nothing when it is turned away as full, neither its own port\'s copy nor the data folder\'s earlier one', () => {
    const far = farWithCopies();
    try {
      const own = far.copy(9444, '/tmp/aio-lt-mine');
      writeFileSync(join(own, 'tree'), 'old\n');
      const earlier = far.copy(9445, '/tmp/aio-lt-mine');
      far.copy(9441, '/tmp/aio-lt-a');
      far.copy(9442, '/tmp/aio-lt-b');
      far.copy(9443, '/tmp/aio-lt-c');
      // Until `ps` shows a stand-in job by name, which a Mac takes a moment to do, the start would tidy it away as ended.
      for (const job of far.standIns) {
        for (let tries = 0; tries < 100; tries += 1) {
          if ((spawnSync('ps', ['-ww', '-p', String(job.pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? '').includes('devapp-job')) break;
          spawnSync('sleep', ['0.1']);
        }
      }
      const started = far.start(9444, '/tmp/aio-lt-mine');
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"busy"');
      expect(started.stdout).not.toContain('stopping');
      expect(existsSync(own) && existsSync(earlier)).toBe(true);
      for (const job of far.standIns.slice(0, 2)) {
        expect(job.exitCode).toBeNull();
        expect(job.signalCode).toBeNull();
      }
    } finally {
      far.endAll();
    }
  }, LIMIT);

  describe('stopping a packaged copy', () => {
    const PRODUCTION = '/Applications/Harness.app/Contents/MacOS/Harness';
    /** A process whose command line starts with `program`, as a launched app's does, and carries the debugging-port switch. */
    function decoy(far: ReturnType<typeof farWithCopies>, program: string, port: number) {
      const child = spawn('bash', ['-c', 'exec -a "$0" perl -e "sleep 60" -- "$1"', program, `--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' });
      far.standIns.push(child);
      return child;
    }
    const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
    const settle = () => new Promise(resolve => setTimeout(resolve, 500));

    it('ends only the Harness started from its own package on its own port, never an arbitrary or everyday Harness', async () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-mine', true, 'packaged');
        const owned = join(dir, 'repo/release-livetest/mac-arm64/Harness.app/Contents/MacOS/Harness');
        writeFileSync(join(dir, 'executable'), owned);
        const mine = decoy(far, owned, 9444);
        const everyday = decoy(far, PRODUCTION, 9444);
        const otherPort = decoy(far, owned, 9445);
        await settle();
        const stopped = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9444', copyJob(far.base, 9444)], { encoding: 'utf8' });
        expect(stopped.status).toBe(0);
        expect(await far.exits(mine)).toBe(true);
        expect(alive(everyday)).toBe(true);
        expect(alive(otherPort)).toBe(true);
        expect(existsSync(dir)).toBe(false);
      } finally { far.endAll(); }
    }, LIMIT);

    it('ends nothing when the recorded program is outside the copy, even if that process carries the copy\'s port', async () => {
      const far = farWithCopies();
      try {
        const dir = far.copy(9444, '/tmp/aio-lt-mine', true, 'packaged');
        writeFileSync(join(dir, 'executable'), PRODUCTION);
        const everyday = decoy(far, PRODUCTION, 9444);
        await settle();
        const stopped = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9444', copyJob(far.base, 9444)], { encoding: 'utf8' });
        expect(stopped.status).toBe(0);
        expect(alive(everyday)).toBe(true);
      } finally { far.endAll(); }
    }, LIMIT);
  });

  it('serves the built screens, with index.html for routes and anything outside the folder', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'dev-app-serve-')));
    temps.push(base);
    mkdirSync(join(base, 'site/assets'), { recursive: true });
    writeFileSync(join(base, 'site/index.html'), '<html>home</html>');
    writeFileSync(join(base, 'site/assets/a.js'), 'console.log(1)');
    writeFileSync(join(base, 'secret.txt'), 'outside');
    const server = spawn('bash', [join(__dirname, 'remote-run.sh'), 'devapp-serve', join(base, 'site'), join(base, 'port')], { stdio: 'ignore' });
    try {
      const portFile = join(base, 'port');
      for (let tries = 0; tries < 100 && !existsSync(portFile); tries += 1) await new Promise(resolve => setTimeout(resolve, 100));
      const at = `http://127.0.0.1:${readFileSync(portFile, 'utf8').trim()}`;
      const script = await fetch(`${at}/assets/a.js`);
      expect(script.headers.get('content-type')).toContain('text/javascript');
      expect(await script.text()).toBe('console.log(1)');
      expect(await (await fetch(`${at}/skills/deep-link`)).text()).toBe('<html>home</html>');
      expect(await (await fetch(`${at}/%2e%2e/secret.txt`)).text()).toBe('<html>home</html>');
    } finally {
      server.kill();
    }
  }, LIMIT);

  it('gives the disposable Windows worker room for a session and its side chat', () => {
    const script = readFileSync(join(__dirname, 'remote-run.sh'), 'utf8');
    const slots = Number(/maxConcurrentInstances = (\d+);/.exec(script)?.[1]);
    expect(slots).toBeGreaterThanOrEqual(2);
  });
});
