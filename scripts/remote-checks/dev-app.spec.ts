import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { WebSocketServer } from 'ws';
import { createServer as createHttpServer, type Server } from 'node:http';
import { freePort } from './free-port.testing';
import { REAL_POWERSHELL, realPowerShell } from './real-powershell.testing';

const require = createRequire(import.meta.url);
interface Load { load: number; cores: number; copies: number; limit: number }
const { main, parse, readSecretPipe, validCaCertificate } = require('./dev-app.js') as {
  validCaCertificate(base64: unknown): boolean;
  readSecretPipe(input: Readable & { isTTY?: boolean }, timeoutMs?: number, what?: string): Promise<Buffer>;
  main(argv: string[], options: {
    cwd?: string; env?: NodeJS.ProcessEnv; write?: (text: string) => void; commonDir?: string;
    answers?: (port: number, waitMs?: number) => Promise<boolean>; localLoad?: () => Load; secretInput?: Readable & { isTTY?: boolean };
    evaluate?: (port: number, expression: string) => Promise<unknown>; buildBundle?: (write: (text: string) => void, root?: string) => Buffer | null;
    checkoutState?: (write: (text: string) => void, root: string) => { commit: string; uncommittedChanges: boolean } | null;
  }): Promise<number>;
  parse(argv: string[]): { action: string; options: { port: number | null; data: string | null; command: string[]; mode: string; needs: string[]; checkedTree: string | null; pcOnly: boolean; coordinatorPort: number | null; after: number; codexLoginIdentity: string | null; remoteChecks: boolean; checkoutProgram: boolean; tls: boolean; fakeKeys: string[]; linuxSpace: string | null } };
};

const LIMIT = 60_000;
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
 * `devapp-load` answers from `load-<host>` (quiet, with no copy there, when there is none), and a `load-<host>.next`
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
    load='{"load":1,"cores":10,"copies":0,"limit":3}'
    [ -f "$FAKE_DIR/load-$host" ] && load="$(cat "$FAKE_DIR/load-$host")"
    [ -f "$FAKE_DIR/load-$host.next" ] && mv "$FAKE_DIR/load-$host.next" "$FAKE_DIR/load-$host"
    [ -f "$FAKE_DIR/after-look-$host" ] && { bash "$FAKE_DIR/after-look-$host"; rm -f "$FAKE_DIR/after-look-$host"; }
    copy=null
    [ -f "$FAKE_DIR/copy-$host" ] && copy="$(cat "$FAKE_DIR/copy-$host")"
    echo "AIO_REMOTE_RESULT ${'$'}{load%\}},\"copy\":$copy}"
    ;;
  *' devapp-providers')
    bash -c "${'$'}{cmd% && bash *}" || exit 1
    if [ -f "$FAKE_DIR/ask-fails-$host" ]; then rm -f "$FAKE_DIR/ask-fails-$host"; exit 255; fi
    tools='{"installed":[]}'
    [ -f "$FAKE_DIR/tools-$host" ] && tools="$(cat "$FAKE_DIR/tools-$host")"
    [ -f "$FAKE_DIR/tools-$host.next" ] && mv "$FAKE_DIR/tools-$host.next" "$FAKE_DIR/tools-$host"
    echo "AIO_REMOTE_RESULT $tools"
    ;;
  *' devapp-start '*)
    cat > "$FAKE_DIR/start-data"
    echo "[dev app] building on $host"
    set -- ${'$'}{cmd#* devapp-start }
    case "$scenario" in pass | lost)
      printf '{"tree":"%s","data":"%s","mode":"%s","fakeKeys":"%s"}' "$(git -C remote-checks/repo.git rev-parse "$2^{tree}")" \
        "$(cat "$FAKE_DIR/start-data")" "$3" "${'$'}{5:-none}" > "$FAKE_DIR/copy-$host" ;;
    esac
    case "$scenario" in
      busy | "busy-$host") echo 'AIO_REMOTE_RESULT {"status":"busy","reason":"the test Mac already runs as many Harness copies as it takes"}' ;;
      failed | failed-cleanup) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"npm run build:main failed"}' ;;
      taken) echo 'AIO_REMOTE_RESULT {"status":"taken","reason":"another live test already has a Harness copy on that debugging port"}' ;;
      lost) exit 255 ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"ready","reason":""}' ;;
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
    # A worker with a test browser reports its own host entry and that the real workers' entries were not changed.
    browserfields=''
    case "$cmd" in *test-browser*)
      browserfields=',"testBrowser":true,"hostKeys":["com.ai_orchestrator.browser_gateway_relay_test_0123456789ab"],"installedRelayUnchanged":true'
      case "$worker" in
        browser-relay-changed) browserfields=',"testBrowser":true,"hostKeys":["com.ai_orchestrator.browser_gateway_relay_test_0123456789ab"],"installedRelayUnchanged":false' ;;
        browser-no-entry) browserfields=',"testBrowser":true,"hostKeys":[],"installedRelayUnchanged":true' ;;
      esac ;;
    esac
    case "$worker" in
      lost | lost-unclean | lost-busy) exit 255 ;;
      fails) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
      fails-unclean) echo 'AIO_REMOTE_RESULT {"status":"failed","reason":"the worker did not register with the coordinator","processGone":false,"folderGone":true}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"ready","joined":false,"nodeId":"11111111-2222-4333-8444-555555555555","name":"lt-disposable-windows-worker","folder":"C:\\Temp\\aio-lt-winworker-9","workspace":"C:\\Temp\\aio-lt-winworker-9\\work","pid":42,"codexLoginPolicy":'"$policy"',"claudeStandIn":'"$standin"',"remoteChecks":'"$checks$tlsfields$browserfields$checkoutfields"'}' ;;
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
  *' devapp-worker-stop '*)
    worker="$(cat "$FAKE_DIR/worker-scenario" 2>/dev/null || echo pass)"
    case "$worker" in
      lost-busy) if [ -e "$FAKE_DIR/busy-seen" ]; then echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":null}'
                 else touch "$FAKE_DIR/busy-seen"; echo 'AIO_REMOTE_RESULT {"status":"busy","reason":"another start or stop of that worker is running"}'; fi ;;
      unclean | lost-unclean) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":false,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
      none) echo 'AIO_REMOTE_RESULT {"status":"none","reason":"this computer has no Windows side, so there is nothing to stop"}' ;;
      stop-relay-changed) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555","registryGone":true,"installedRelayUnchanged":false}' ;;
      *) echo 'AIO_REMOTE_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":"11111111-2222-4333-8444-555555555555"}' ;;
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
  # takes longer to say held than the test allows, as a busy far computer's can.
  *' devapp-hold '*)
    echo $$ >> "$FAKE_DIR/hold-pids"
    case "$scenario" in no-tunnel | no-tunnel-probe-lost) exit 255 ;; esac
    if [ "$scenario" = slow-tunnel ] && [ ! -e "$FAKE_DIR/slow-seen" ]; then touch "$FAKE_DIR/slow-seen"; sleep 8; fi
    echo held; exec sleep 30 ;;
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
  *' devapp-stop '*) [ "$scenario" = failed-cleanup ] && exit 255; rm -f "$FAKE_DIR/copy-$host"; echo "stopped the Harness copy on port ${'$'}{cmd##* }" ;;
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
    for (const file of ['scripts/remote-checks/live-test-copy.js', 'src/main/app/live-test-context.ts']) {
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

async function run(setup: Setup, argv: string[], {
  scenario = 'pass', cwd = setup.root, answers = true as boolean | ((port: number) => Promise<boolean>), here = QUIET, localLoad = () => here, workerScenario = 'pass', srScenario = 'pass',
  secretInput = undefined as (Readable & { isTTY?: boolean }) | undefined,
  onWrite = (_text: string) => { /* optional scheduler observation */ },
  evaluate = async (_port: number, _expression: string): Promise<unknown> => 'Win32',
  env = {} as NodeJS.ProcessEnv,
  buildBundle = (_write: (text: string) => void, _root?: string): Buffer | null => gzipSync(WORKER_PROGRAM),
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
    answers: typeof answers === 'function' ? answers : async () => answers,
    localLoad,
    ...(secretInput ? { secretInput } : {}),
    evaluate,
    buildBundle,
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
    expect(sshLog).toMatch(/^pc: .* devapp-start \d+ [0-9a-f]+ windows 0 none$/m);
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
    expect(output).toContain('reports its platform as Linux x86_64, not Windows, so it was stopped');
    expect(output).not.toContain('Harness is running on');
    expect(sshLog).toContain(` devapp-stop ${port}`);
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
      writeFileSync(join(setup.fake, 'copy-pc'), JSON.stringify({ tree: 'old', data: '/tmp/aio-lt-spec', mode: 'dev' }));
      const { code, sshLog } = await run(setup, await argv());
      expect(code).toBe(0);
      expect(sshLog).toMatch(/^pc: .* devapp-stop \d+$/m);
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
    expect(started).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 none$/);
    const commit = started.split(' ').at(-4)!;
    // The snapshot holds the uncommitted edit, and it reached the far store.
    const store = join(setup.fake, 'home/remote-checks/repo.git');
    expect(git(store, 'show', `${commit}:a.ts`)).toBe('changed, not committed');
    expect(sshLog).toContain(` devapp-hold ${port}`);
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
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port}$`, 'm'));
    expect(code).toBe(0);
    expect(output).toContain('Harness is running on the Windows PC');
    expect(holder.exitCode).toBe(0);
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
    expect(sshLog).toMatch(/^pc: .* devapp-stop /m);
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
    expect(sshLog).toContain(' devapp-stop ');
  }, LIMIT);

  it('reports cleanup that could not be confirmed after a failed build', async () => {
    const setup = setUp();
    const { code, output } = await run(setup, ['start', '--port', String(await freePort()), '--data', '/tmp/aio-lt-spec'], { scenario: 'failed-cleanup' });
    expect(code).toBe(1);
    expect(output).toContain('cleanup of the failed copy could not be confirmed');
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
    expect(sshLog).toContain(` devapp-stop ${port}`);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
    // The reasons stay in the port's tunnel log, for whoever looks afterwards.
    const log = readFileSync(join(setup.dir, 'dev-apps', `${port}.tunnel.log`), 'utf8');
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
    expect(sshLog).toContain(` devapp-stop ${port}`);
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
  it('asks each computer which has the copy, and stops it there', async () => {
    const setup = setUp({}, { pc: true });
    writeFileSync(join(setup.fake, 'copy-pc'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev"}');
    const port = await freePort();
    const { code, sshLog } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-stop ${port}$`, 'm'));
    expect(sshLog).not.toMatch(/^far: .* devapp-stop /m);
    writeFileSync(join(setup.fake, 'copy-pc'), '{"tree":"x","data":"/tmp/aio-lt-spec","mode":"dev"}');
    expect((await run(setup, ['shell', '--port', String(port), 'true'])).sshLog).toMatch(/^pc: .* devapp-shell /m);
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
  it('stops the copy on the machine it started on and forgets it here', async () => {
    const setup = setUp();
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec'])).code).toBe(0);
    const { code, output } = await run(setup, ['stop', '--port', String(port)]);
    expect(code).toBe(0);
    expect(output).toContain(`stopped the Harness copy on port ${port}`);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.json`))).toBe(false);
  }, LIMIT);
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
  /** A copy started on the PC, as a Windows check would. */
  async function copyOnPc() {
    const setup = setUp({}, { pc: true });
    const port = await freePort();
    expect((await run(setup, ['start', '--port', String(port), '--data', '/tmp/aio-lt-spec', '--pc'])).code).toBe(0);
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791$`, 'm'));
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 someone@example.org$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ nodeId: WORKER_ID, codexLoginPolicy: true });
  }, LIMIT);

  it('records no sign-in policy when no account was asked for', async () => {
    const { setup, port } = await copyOnPc();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791$`, 'm'));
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - - - linux-space$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ nodeId: WORKER_ID, remoteChecks: true });
    // Without the flag the receipt says there are none, and the argument list is as it was.
    const plain = await worker(setup, port);
    expect(plain.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791$`, 'm'));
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

  it('sends the stand-in Claude and the worker program built from this checkout as the second and third stdin lines, and the work time as an argument', async () => {
    const { setup, port } = await copyOnPc();
    await fakeCopy(port);
    const { code, output, sshLog } = await run(setup, ['worker-start', '--port', String(port), '--coordinator-port', '49791', '--claude-stand-in', '--stand-in-seconds', '45'], {
      workerScenario: 'pass', secretInput: Readable.from([Buffer.from(`${TOKEN}\n`)]),
    });
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - - 45$`, 'm'));
    expect(sshLog).not.toContain(TOKEN);
    const [token, standIn, bundle, ...rest] = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
    expect(token).toBe(TOKEN);
    expect(rest).toEqual(['']);
    // The worker program of this checkout, gzipped, is the third line: the installed one on the PC may predate the isolation.
    expect(gunzipSync(Buffer.from(bundle!, 'base64')).equals(WORKER_PROGRAM)).toBe(true);
    expect(Buffer.from(standIn!, 'base64').toString('utf8')).toBe(readFileSync(join(__dirname, 'claude-limit-stand-in.js'), 'utf8'));
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(output)![1])).toMatchObject({ nodeId: WORKER_ID, claudeStandIn: true, standInSeconds: 45 });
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
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - - - - - test-browser$`, 'm'));
      expect(sshLog).not.toContain(TOKEN);
      const [token, bundle, ...rest] = readFileSync(join(setup.fake, 'worker-token'), 'utf8').split('\n');
      expect(token).toBe(TOKEN);
      expect(rest).toEqual(['']);
      expect(gunzipSync(Buffer.from(bundle!, 'base64')).equals(WORKER_PROGRAM)).toBe(true);
      expect(output).not.toContain('signed in to Claude');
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

    it('puts the test browser last, after the other options', async () => {
      const { sshLog } = await startWithBrowser('pass', ['--remote-checks']);
      expect(sshLog).toMatch(/devapp-worker-start \d+ 49791 - - - linux-space - test-browser$/m);
    }, LIMIT);

    it('does not call the start done when the copy shows a refused or not yet running test browser', async () => {
      const refused = await startWithBrowser('pass', [], { error: 'the worker test browser is refused: test_browser_extension_has_no_test_bridge' });
      expect(refused.code).toBe(1);
      expect(refused.output).toContain('connected with a running test browser: the worker test browser is refused: test_browser_extension_has_no_test_bridge');
      expect(refused.output).toContain('worker-stop');
      expect(refused.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
    }, LIMIT);

    it('does not call the start done when the real workers\' registrations changed or no own entry was made', async () => {
      const changed = await startWithBrowser('browser-relay-changed');
      expect(changed.code).toBe(1);
      expect(changed.output).toContain('installedRelayUnchanged false');
      expect(changed.output).not.toContain('AIO_DEV_APP_WORKER_RECEIPT');
      const none = await startWithBrowser('browser-no-entry');
      expect(none.code).toBe(1);
      expect(none.output).toContain('host entries []');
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 someone@example.org - 120$`, 'm'));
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
    const back = await run(setup, ['worker-resume', '--port', String(port)]);
    expect(back.code).toBe(0);
    expect(back.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-resume ${port}$`, 'm'));
    expect(back.output).toContain(`is back as node ${WORKER_ID}`);
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(back.output)![1])).toMatchObject({ status: 'resumed', nodeId: WORKER_ID });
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
    return { setup, port };
  }
  const tokenPipe = () => Readable.from([Buffer.from(`${TOKEN}\n`)]);

  it('joins a copy on the test Mac: the Mac names its Tailscale address, and the PC\'s worker is started at it', async () => {
    const { setup, port } = await copyOnMac();
    const { code, output, sshLog } = await worker(setup, port);
    expect(code).toBe(0);
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-coordinator ${port} 49791$[\\s\\S]*^pc: .* devapp-worker-start ${port} 49791 - 100\\.101\\.102\\.103$`, 'm'));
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 someone@example.org 100\\.101\\.102\\.103$`, 'm'));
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
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - - - - - - checkout-program$`, 'm'));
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
      expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - 100\\.101\\.102\\.103 - - tls - checkout-program$`, 'm'));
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
    expect(sshLog).toMatch(new RegExp(`^far: .* devapp-coordinator ${port} 49791$[\\s\\S]*^far: .* devapp-shell ${port}$[\\s\\S]*^pc: .* devapp-worker-start ${port} 49791 - 100\\.101\\.102\\.103 - - tls$`, 'm'));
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
    expect(sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791 - 100\\.101\\.102\\.103 45 - tls$`, 'm'));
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
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port}$`, 'm'));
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
    expect(stopped.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-stop ${port}$[\\s\\S]*^far: .* devapp-stop ${port}$`, 'm'));
    expect(expressions).toHaveLength(1);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(false);
  }, LIMIT);

  it('still stops the Mac copy when its worker cannot be confirmed gone, keeps the record and fails the stop', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['stop', '--port', String(port)], { workerScenario: 'unclean' });
    expect(stopped.code).toBe(1);
    expect(stopped.output).toContain('could not be confirmed gone');
    expect(stopped.sshLog).toMatch(new RegExp(`^far: .* devapp-stop ${port}$`, 'm'));
    expect(existsSync(join(setup.fake, 'copy-far'))).toBe(false);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(true);
  }, LIMIT);

  it('forgets the record of a worker that is no longer there, so a later copy on that port starts clean', async () => {
    const { setup, port } = await copyOnMac();
    expect((await worker(setup, port)).code).toBe(0);
    const stopped = await run(setup, ['worker-stop', '--port', String(port)], { workerScenario: 'none' });
    expect(stopped.code).toBe(0);
    expect(existsSync(join(setup.dir, 'dev-apps', `${port}.worker.json`))).toBe(false);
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
    const lost = await worker(setup, port, 'lost');
    expect(lost.code).toBe(1);
    expect(lost.output).toContain('What it left was removed');
    expect(lost.sshLog).toMatch(new RegExp(`^pc: .* devapp-worker-start ${port} 49791$[\\s\\S]*^pc: .* devapp-worker-stop ${port}$`, 'm'));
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
   * check that the copy lists the worker's node as connected now with `live` (by default connected).
   */
  async function fakeCopy(port: number, {
    listed = false, refuse = false, signIn = STAND_IN_SIGNED_IN as unknown, pairing = { held: true, expiresAt: Date.now() + 3_600_000 } as unknown,
    live = { node: { status: 'connected', platform: 'win32' } } as unknown,
    nodeLists = null as null | unknown[][],
  } = {}) {
    const expressions: string[] = [];
    const server: Server = createHttpServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(request.url === '/json/list' ? JSON.stringify([{ type: 'page', id: 'page-1', url: 'http://127.0.0.1/' }]) : '{}');
    });
    const sockets = new WebSocketServer({ server });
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
    const stopped = await run(setup, ['worker-stop', '--port', String(port)]);
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain('does not answer, so there is no record of the worker');
    expect(JSON.parse(/^AIO_DEV_APP_WORKER_RECEIPT (.*)$/m.exec(stopped.output)![1]!)).toMatchObject({ nodeRevoked: false });
  }, LIMIT);

  it('revokes the node of a worker whose start failed after it had signed in', async () => {
    const { setup, port } = await copyOnPc();
    const expressions = await fakeCopy(port);
    const failed = await worker(setup, port, 'fails');
    expect(failed.code).toBe(1);
    expect(expressions).toHaveLength(1);
    expect(failed.output).toContain('was revoked in the copy');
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
    expect(sshLog).toMatch(/ devapp-start \d+ [0-9a-f]+ dev 0 anthropic,openai$/m);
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
    const stopped = far(['devapp-stop', '9444']);
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toContain('stopped the Harness copy on port 9444');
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

    /**
     * The copy's own launch, run from the real function with stand-ins for `open`, Xvfb and Harness's executable: they record
     * the environment Harness would have been opened with. `mac` picks the `open --env` route or the Linux `env` route.
     */
    function launched(keys: string | null, mac: boolean) {
      const far = farWithCopies();
      const dir = far.copy(9556, '/tmp/aio-lt-a', false);
      if (keys !== null) writeFileSync(join(dir, 'fake-keys'), `${keys}\n`);
      const bin = join(far.base, 'bin');
      mkdirSync(bin);
      const record = join(far.base, 'seen');
      writeFileSync(join(bin, 'open'), `#!/bin/bash\nprintf '%s\\n' "$@" > ${JSON.stringify(record)}\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'Xvfb'), '#!/bin/bash\necho 99 >&4\nexec sleep 5\n', { mode: 0o755 });
      const executable = join(bin, 'harness');
      writeFileSync(executable, `#!/bin/bash\nenv | grep -E '^(ANTHROPIC_API_KEY|OPENAI_API_KEY|AIO_LIVETEST_FAKE_KEYS|DISPLAY|AIO_DEV_USER_DATA_PATH)=' | sort > ${JSON.stringify(record)}\n`, { mode: 0o755 });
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
        spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9557'], { encoding: 'utf8', timeout: 30_000 });
      }
    }, 120_000);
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
    return { base, copy, start, standIns, exits, endAll, commit };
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
case "$(cat "$AIO_WINDOWS_MOUNT/scenario" 2>/dev/null)" in
  silent) exit 0 ;;
  hang) case "$*" in *'-Action start'*) echo $$ > "$AIO_WINDOWS_MOUNT/hanging"; exec sleep 60 ;; esac
        printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true}\r\n' ;;
  unclean) printf 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":false,"folderGone":true}\r\n' ;;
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
    return { ...far, copy, endAll, listen, mount, run, read, scenario: (value: string) => writeFileSync(join(mount, 'scenario'), value) };
  }

  it('refuses a bad port, the installed Harness\'s port or a token that is not one word, before anything else', () => {
    const far = farWithWindows();
    try {
      expect(far.run(['devapp-worker-start', '80', '49791'], 'token\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '4878'], 'token\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791'], 'two words\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791'], '\n').status).toBe(4);
      expect(far.run(['devapp-worker-start', '9444', '49791'], `${'x'.repeat(4097)}\n`).status).toBe(4);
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
      far.run(['devapp-worker-start', '9444', coordinator], 'placeholder-token\n');
      far.run(['devapp-worker-stop', '9444']);
      const calls = far.read('calls.log').split('\n');
      expect(calls.find((line) => line.includes('-Action start'))).toMatch(new RegExp(`-CoordinatorPort ${coordinator} -LinuxAddress (none|(?!127\\.)\\d{1,3}(\\.\\d{1,3}){3}) -CoordinatorHost none$`));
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
        expect(far.run(['devapp-worker-start', '9444', '49791', bad], 'token\n').status, bad).toBe(4);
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
      expect(far.run(['devapp-worker-start', '9444', coordinator, 'someone@example.org'], 'placeholder-token\n').stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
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
      far.run(['devapp-worker-start', '9444', coordinator], 'placeholder-token\n');
      expect(far.read('identity-seen')).toBe('');
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('starts no worker for a port with no running copy, or on a computer with no Windows side', () => {
    const far = farWithWindows();
    const none = farWithWindows(false);
    try {
      expect(far.run(['devapp-worker-start', '9444', '49791'], 'token\n').stdout).toContain('"reason":"there is no running Harness copy');
      none.copy(9444, '/tmp/aio-lt-w');
      expect(none.run(['devapp-worker-start', '9444', '49791'], 'token\n').stdout).toContain('"reason":"this computer has no Windows side');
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
      const started = far.run(['devapp-worker-start', '9444', port], 'token\n');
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
      const started = far.run(['devapp-worker-start', '9444', coordinator], 'placeholder-token\n');
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
      expect(far.read('token-seen')).toBe('placeholder-token');
      expect(far.read('wslenv-seen')).toContain('AIO_WORKER_TOKEN');
      expect(far.read('calls.log')).not.toContain('placeholder-token');
      expect(far.read('calls.log')).toContain(`-Action start -Port 9444 -CoordinatorPort ${coordinator}`);
      expect(far.read('temp-during')).toContain('aio-lt-winworker-9444.ps1');
      expect(readdirSync(join(far.mount, 'c/Temp'))).toEqual([]);
      expect(readFileSync(join(dir, 'winworker'), 'utf8').trim()).toBe(coordinator);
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
      expect(far.run(['devapp-worker-start', '9444', coordinator], 'token\n').stdout).toContain('"reason":"the Windows side gave no answer"');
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
      const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator], {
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

  it('removes a worker when the start is cut off by a signal, as a dropped connection does', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('hang');
      const child = spawn('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', coordinator], {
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
      far.run(['devapp-worker-start', '9444', coordinator], 'token\n');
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

  it('remembers the worker\'s node id past its folder, so a later stop can still name the node to revoke', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      far.copy(9444, '/tmp/aio-lt-w');
      far.scenario('node-once');
      far.run(['devapp-worker-start', '9444', coordinator], 'token\n');
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"nodeId":"aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"');
      // The folder is gone now: Windows has no config left to read, but the id was kept here.
      expect(far.run(['devapp-worker-stop', '9444']).stdout).toContain('"nodeId":"aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"');
      expect(existsSync(join(far.base, 'devapps/winworker-9444.node'))).toBe(true);
      // It goes with the copy, so a later copy on this port never inherits it.
      far.run(['devapp-stop', '9444']);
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
      far.run(['devapp-worker-start', '9444', coordinator], 'token\n');
      const stopped = far.run(['devapp-stop', '9444']);
      expect(stopped.stdout).toContain('stopped the disposable Windows worker for the copy on port 9444');
      expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
      expect(existsSync(dir)).toBe(false);
      expect(await far.exits(far.standIns[0])).toBe(true);
      // A copy without a worker asks nothing of Windows.
      const other = far.copy(9445, '/tmp/aio-lt-x');
      const callsBefore = far.read('calls.log');
      expect(far.run(['devapp-stop', '9445']).stdout).not.toContain('Windows worker');
      expect(far.read('calls.log')).toBe(callsBefore);
      expect(existsSync(other)).toBe(false);
    } finally {
      far.endAll();
    }
  }, LIMIT);

  it('reports a worker it could not stop when the copy goes, and removes the copy anyway', async () => {
    const far = farWithWindows();
    const coordinator = await far.listen();
    try {
      const dir = far.copy(9444, '/tmp/aio-lt-w');
      far.run(['devapp-worker-start', '9444', coordinator], 'token\n');
      far.scenario('unclean');
      expect(far.run(['devapp-stop', '9444']).stdout).toContain('could not be confirmed stopped');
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
        const started = far.run(['devapp-worker-start', '9444', '49791', '-', TAILNET], 'placeholder-token\n');
        expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"ready"');
        const calls = far.read('calls.log');
        expect(calls).toContain(`-Action start -Port 9444 -CoordinatorPort 49791 -LinuxAddress none -CoordinatorHost ${TAILNET}`);
        expect(far.read('token-seen')).toBe('placeholder-token');
        expect(far.read('identity-seen')).toBe('');
        expect(calls).not.toContain('placeholder-token');
        const [at, address] = readFileSync(MARKER(far, 9444), 'utf8').trim().split(' ');
        expect(Number(at)).toBeGreaterThanOrEqual(before);
        expect(address).toBe(TAILNET);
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
        far.run(['devapp-worker-start', '9444', '49791', 'someone@example.org', TAILNET], 'token\n');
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
          expect(far.run(['devapp-worker-start', '9444', '49791', '-', bad], 'token\n').status, bad).toBe(4);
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
        expect(none.run(['devapp-worker-start', '9444', '49791', '-', TAILNET], 'token\n').stdout).toContain('"reason":"this computer has no Windows side');
        expect(existsSync(MARKER(none, 9444))).toBe(false);
      } finally {
        none.endAll();
      }
    }, LIMIT);

    it('drops the marker when the worker is confirmed gone, and keeps it when that could not be confirmed', () => {
      const far = farWithWindows();
      try {
        far.run(['devapp-worker-start', '9444', '49791', '-', TAILNET], 'token\n');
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
        const started = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-worker-start', '9444', '49791', '-', TAILNET], {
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
        far.run(['devapp-worker-start', '9444', '49791', '-', TAILNET], 'token\n');
        far.run(['devapp-worker-start', '9445', '49791', '-', TAILNET], 'token\n');
        const now = Math.floor(Date.now() / 1000);
        writeFileSync(MARKER(far, 9444), `${now - 5 * 3600} ${TAILNET}\n`);
        writeFileSync(MARKER(far, 9445), `${now - 3600} ${TAILNET}\n`);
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
        far.run(['devapp-worker-start', '9444', '49791', '-', TAILNET], 'token\n');
        writeFileSync(MARKER(far, 9444), `${Math.floor(Date.now() / 1000) - 5 * 3600} ${TAILNET}\n`);
        far.scenario('unclean');
        far.copy(9446, '/tmp/aio-lt-other');
        far.start(9446, '/tmp/aio-lt-mine', 'dev', { AIO_WINDOWS_MOUNT: far.mount });
        expect(far.read('calls.log')).toContain('-Action stop -Port 9444');
        expect(existsSync(MARKER(far, 9444))).toBe(true);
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
        expect(run(far, ['devapp-stop', '9444']).stdout).toContain('stopped the Harness copy on port 9444');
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
      far.copy(9443, '/tmp/aio-lt-c');
      const started = far.start(9444, '/tmp/aio-lt-mine');
      expect(started.stdout).toContain("stopping this data folder's earlier copy on port 9445");
      expect(existsSync(earlier)).toBe(false);
      expect(await far.exits(far.standIns[0])).toBe(true);
      // The three others still fill the machine, so this start goes no further.
      expect(started.stdout).toContain('AIO_REMOTE_RESULT {"status":"busy"');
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
        const stopped = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9444'], { encoding: 'utf8' });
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
        const stopped = spawnSync('bash', [join(far.base, 'remote-run.sh'), 'devapp-stop', '9444'], { encoding: 'utf8' });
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
