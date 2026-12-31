#!/usr/bin/env bash
# Runs on the test machine. scripts/remote-checks/run-remote.js sends this file with
# every run, so nothing needs deploying.
#
#   bases                                    list commits the machine already has
#   receive <commit> <base|none>             take a git pack on stdin and name the snapshot
#   related <id>                             take a JSON list of source files on stdin; the run tests only what relates to them
#   checks <id>                              take check commands on stdin, one a line; the run does those instead of tests
#   argv <id>                                take a JSON list of the runner's own arguments on stdin; the run passes them on
#   reporter <id>                            take a Vitest reporter file on stdin; the run writes its report with that one
#   redactor <id>                            take redact-output.js on stdin; the run's output goes through it, and that reporter uses it
#   run <id> <commit> <ci> <no-cache>        run the suite, streaming output; last line is the result
#   fetch <id>                               send the JSON report, gzipped, then tidy up
#   devapp-start <port> <commit> [mode] [unlock] [fake-keys] [queue owner|none] [codex-pin|none] [claude sign-in folders]
#                                            start a live test's Harness copy (data folder on stdin); see below
#   devapp-launch-env <port>                 the NAME=value lines a copy was launched with beyond its own (fake key and sign-in folder names)
#   devapp-sign-ins <names>                  whether this computer's Harness has those Claude sign-in folders (one result line)
#   devapp-hold <port> <owner|job>           the tunnel's far end, for that copy only
#   devapp-stop <port> <owner|job>           stop that one copy (by its queue owner or job id, never by port alone)
#   devapp-probe <port>                      does the copy's debugging port answer here? (one result line)
#   devapp-shell <port>                      run a script from stdin beside a copy
#   devapp-extend <port> <hours>             keep a live copy longer, to 7 days after it started at most
#   devapp-status                            list the copies here
#   devapp-worker-start <port> <coordinator> <worker id> [account|-] [tailnet address|-] [stand-in seconds|-] [linux-space|-]   a disposable Windows worker for the copy on <port>
#                                            (token on stdin, then, when seconds are given, the stand-in Claude script and the gzipped
#                                            worker program built from the caller's checkout, each as one base64 line; later
#                                            arguments [tls|-] [test-browser|-] [checkout-program|-] are described at the function),
#                                            here or, with an address, on another computer; see below
#   devapp-worker-hold <port>                end that worker's processes but keep its folder and node, so it can come back as the same computer
#   devapp-worker-resume <port>              start a held worker again; it reconnects as the same node
#   devapp-worker-linux-space <port> <status|off|on>   read or set the test-runs switch of that worker's own test-machine config
#   devapp-coordinator <port> <coordinator>  this computer's Tailscale address, and proof the copy's coordinator listens on it
#   devapp-worker-stop <port> [worker id]    stop it (with an id, only the worker of the start that made it) and remove its folder
#   devapp-sr <start|focus|log|stop> <port> [seen] the Windows screen reader (NVDA) of a Windows desktop copy; see below
#   devapp-load <port>                       how busy this machine is, and whether that port's copy is here
#   devapp-providers                         which AI tools are installed here
#
# With AIO_PROJECT and AIO_SUITE set, each of those works on that repository instead, in its own
# store and checkouts, using a recipe at the bottom of this file. It shares the same slots.
#
# With AIO_SMALL_RUN=1 a run takes one of the small-run slots instead (small-1 to small-N, N from AIO_SMALL_SLOT_COUNT,
# 4 by default), so named lists sent while the Mac is switched off don't queue behind full runs. Each has its own checkout.
#
# On Linux a run lives in its own systemd scope, so stopping it kills everything it started,
# including detached children, which closing SSH alone would leave running. A Mac has no systemd,
# so there a run leads its own process group instead, which catches everything except a child that
# starts a session of its own. The caller holds stdin open for the whole run: when that closes, the
# connection has gone.
set -u

SELF="$(readlink -f "$0")"
BASE="$(dirname "$SELF")"
PROJECT="${AIO_PROJECT:-}"
SUITE="${AIO_SUITE:-}"
HOME_OF_PROJECT="$BASE${PROJECT:+/projects/$PROJECT}"
REPO="$HOME_OF_PROJECT/repo.git"
RUNS="$BASE/runs"
SLOT_COUNT=3
# Harness's Computers page can choose another number, which run-remote.js passes on.
case "${AIO_SLOT_COUNT:-}" in [1-8]) SLOT_COUNT="$AIO_SLOT_COUNT" ;; esac
SLOT_NAMES="$(seq 1 "$SLOT_COUNT")"
if [ "${AIO_SMALL_RUN:-}" = 1 ]; then
  SMALL_SLOT_COUNT=4
  case "${AIO_SMALL_SLOT_COUNT:-}" in [1-8]) SMALL_SLOT_COUNT="$AIO_SMALL_SLOT_COUNT" ;; esac
  SLOT_NAMES="$(seq 1 "$SMALL_SLOT_COUNT" | sed 's/^/small-/')"
fi
SLOT_WAIT_SECONDS=180
# A machine tried before another in the list doesn't wait for a slot: the next one might have one free. run-remote.js
# sends AIO_SLOT_WAIT=0 for those; any other value waits as usual.
[ "${AIO_SLOT_WAIT:-}" = 0 ] && SLOT_WAIT_SECONDS=0
RUN_LIMIT_SECONDS=3600
SNAPSHOT_MAX_AGE_SECONDS=86400
BASE_LIMIT=500
BUSY=75
RESULT_PREFIX='AIO_REMOTE_RESULT '

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

# macOS has neither systemd nor flock, and its date, sha256sum, tail and mv lack the GNU options used
# here. These stand in on a Mac; on Linux each is the command it always was.
if [ "$(uname -s)" = Darwin ]; then MAC=1; NODE_PLATFORM=darwin-arm64; else MAC=0; NODE_PLATFORM=linux-x64; fi
# Spotlight indexed the checkouts and installs here (about 10 GB, rebuilt constantly), which held the test Mac's load
# over the dev-app limit on 20 November 2026. This marker keeps the folder out of its index.
if [ "$MAC" = 1 ] && [ ! -e "$BASE/.metadata_never_index" ]; then : > "$BASE/.metadata_never_index"; fi
# An ssh command on a Mac reads no login profile, so it sees only the system's folders. Tests need rg and flock, from
# Homebrew there; after the system's own, so bash, perl and tar stay the ones above.
[ "$MAC" = 1 ] && [ -d /opt/homebrew/bin ] && PATH="$PATH:/opt/homebrew/bin"

sha256() {
  if [ "$MAC" = 1 ]; then shasum -a 256 "$@"; else sha256sum "$@"; fi
}

now_ms() {
  if [ "$MAC" = 1 ]; then perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'; else date +%s%3N; fi
}

# Runs the rest of the arguments holding an exclusive lock on the first, or exits BUSY at once if
# another run holds it. On a Mac the lock also reaches the command's children, which `flock -o`
# keeps from them on Linux, so there a stray child can hold a slot until it ends.
with_lock() {
  local lock="$1"
  shift
  if [ "$MAC" = 1 ]; then
    AIO_BUSY="$BUSY" perl -MFcntl=:flock -e '
      $^F = 255;  # keep the lock open across exec
      open(my $held, ">>", shift) or exit 1;
      flock($held, LOCK_EX | LOCK_NB) or exit $ENV{AIO_BUSY};
      exec @ARGV or exit 127;
    ' "$lock" "$@"
  else
    flock -n -o -E "$BUSY" "$lock" "$@"
  fi
}

ensure_repo() {
  [ -d "$REPO" ] || { mkdir -p "$HOME_OF_PROJECT" && git init -q --bare "$REPO"; }
}

cmd_bases() {
  ensure_repo
  git -C "$REPO" for-each-ref --sort=-committerdate "--count=$BASE_LIMIT" --format='%(objectname)' refs/bases/
}

# Snapshots are temporary. Real commits only matter as a starting point for the next send, so the
# newest few hundred are enough, however old a quiet project's commits are.
tidy() {
  local now name stamp
  now="$(date +%s)"
  git -C "$REPO" for-each-ref --format='%(refname) %(committerdate:unix)' refs/snapshots/ |
    while read -r name stamp; do
      if [ $((now - stamp)) -gt "$SNAPSHOT_MAX_AGE_SECONDS" ]; then git -C "$REPO" update-ref -d "$name"; fi
    done
  git -C "$REPO" for-each-ref --sort=-committerdate --format='%(refname)' refs/bases/ | tail -n "+$((BASE_LIMIT + 1))" |
    while read -r name; do git -C "$REPO" update-ref -d "$name"; done
  find "$RUNS" -mindepth 1 -maxdepth 1 -type d -mmin +1440 -exec rm -rf {} + 2>/dev/null
  # Every run rewrites its own version, so only retired versions get this old.
  find "$BASE" -maxdepth 1 -name 'remote-run-*' -mtime +7 -delete 2>/dev/null
  if [ -z "$(find "$HOME_OF_PROJECT/last-gc" -mmin -1440 2>/dev/null)" ]; then
    touch "$HOME_OF_PROJECT/last-gc"
    with_lock "$HOME_OF_PROJECT/gc.lock" git -C "$REPO" gc --quiet --prune=2.days.ago
  fi
}

cmd_receive() {
  local commit="$1" base="$2"
  ensure_repo
  mkdir -p "$RUNS"
  git -C "$REPO" index-pack --stdin --fix-thin >/dev/null || exit 1
  git -C "$REPO" update-ref "refs/snapshots/$commit" "$commit" || exit 1
  if [ "$base" != none ]; then git -C "$REPO" update-ref "refs/bases/$base" "$base" || exit 1; fi
  # The snapshot is safely stored by now, so housekeeping can't fail the send.
  tidy || true
}

# The run's outcome, as one line of JSON. Every value here is hex, a number, or a fixed word.
write_result() {
  local dir="$1" status="$2" reason="$3" exit_code="$4" tree="$5" node="$6" lock="$7" root="$8" waited="${9:-0}" tests="${10:-0}"
  printf '{"status":"%s","reason":"%s","exit":%s,"tree":"%s","node":"%s","lock":"%s","root":"%s","waited":%s,"tests":%s}\n' \
    "$status" "$reason" "$exit_code" "$tree" "$node" "$lock" "$root" "$waited" "$tests" > "$dir/result.tmp"
  mv "$dir/result.tmp" "$dir/result"
}

setup_failed() {
  echo "[remote checks] $2"
  write_result "$1" setup-failed "$2" 1 '' '' '' ''
  exit 0
}

# A project may name only a major version. Any we already have will do; the newest otherwise.
full_node_version() {
  case "$1" in
    v*.*.*) echo "$1" ;;
    *.*.*) echo "v$1" ;;
    *)
      local major="${1#v}" have
      have="$(ls -d "$BASE/node/v$major".* 2>/dev/null | sort -V | tail -n 1)"
      if [ -n "$have" ]; then basename "$have"
      else curl -fsSL "https://nodejs.org/dist/latest-v$major.x/" | grep -o "node-v$major\.[0-9.]*-$NODE_PLATFORM" | head -n 1 | sed -e 's/^node-//' -e "s/-$NODE_PLATFORM\$//"
      fi
      ;;
  esac
}

ensure_node() {
  local version dir
  version="$(full_node_version "$1")"
  [ -n "$version" ] || return 1
  dir="$BASE/node/$version"
  if [ ! -x "$dir/bin/node" ]; then
    mkdir -p "$BASE/node"
    local staging
    staging="$(mktemp -d "$BASE/node/.fetch-XXXXXX")"
    curl -fsSL "https://nodejs.org/dist/$version/node-$version-$NODE_PLATFORM.tar.xz" |
      tar -xJ --strip-components=1 -C "$staging" || { rm -rf "$staging"; return 1; }
    # Another run may have fetched the same version meanwhile: keep the first.
    if [ "$MAC" = 1 ]; then
      if [ -e "$dir" ]; then rm -rf "$staging"; else mv "$staging" "$dir"; fi
    else
      mv -T "$staging" "$dir" 2>/dev/null || rm -rf "$staging"
    fi
  fi
  PATH="$dir/bin:$PATH"
}

install_stamp() {
  cat package-lock.json package.json .npmrc 2>/dev/null | sha256 | cut -d' ' -f1
  node -v
}

# The tracked files the compile reads: everything except spec files and docs. $1 is a commit or tree; any further
# arguments are git's own options (the Mac-side job reads the snapshot's bare repository with --git-dir).
dist_inputs() {
  local tree="$1"
  shift
  git "$@" ls-tree -r "$tree" | grep -Ev $'\t(docs/|.*\\.(spec|test)\\.ts$)'
}

# Five specs start a real worker from dist, and an old dist must never meet new code. A cold compile takes
# about 45 s, which is most of a small run, so the compiled dist stays in the slot's checkout and is reused when
# nothing the compile reads has changed. The stamp is every tracked file except spec files (which
# tsconfig.electron.json leaves out) and docs, plus the Node version; lockfile, tsconfig and sync-dist.js
# are tracked files, so they are in it. When the stamp differs, tsc runs incrementally over the kept dist
# (its build info lives in dist), so only the changed files compile (about 25 s in all). That leaves the
# output of a deleted source file behind, which only matters to a spec that checks a file is absent from dist; a
# removed dist folder starts a cold build. sync-dist.js always runs again so that build-info.json names this commit.
# A type error is the job's own fault, not the machine's: tsc still writes its output,
# so sync-dist runs regardless and the tests show the truth.
build_dist() {
  local stamp_file="$BASE/slots/$1/dist-stamp" tree_stamp_file="$BASE/slots/$1/dist-tree-stamp" tree_stamp stamp
  # The tree stamp is what cmd_job matches to pick the slot whose dist already fits (it can't know the Node version yet).
  # It names the full stamp it was written beside, because the runner from before it (which older checkouts still send)
  # rebuilds or deletes dist and changes only the full stamp; order_slots_by_dist trusts it only while the two agree.
  # It is written on reuse too, because a dist kept by that runner has only the full stamp.
  tree_stamp="$(dist_inputs HEAD | sha256 | cut -d' ' -f1)"
  stamp="$({ dist_inputs HEAD; node -v; } | sha256 | cut -d' ' -f1)"
  if [ "$stamp" = "$(cat "$stamp_file" 2>/dev/null)" ] && [ -d dist/main ]; then
    echo "[remote checks] dist is current"
    node scripts/sync-dist.js
    printf '%s %s\n' "$tree_stamp" "$stamp" > "$tree_stamp_file"
    return
  fi
  echo "[remote checks] building dist"
  rm -f "$stamp_file" "$tree_stamp_file"
  node node_modules/typescript/bin/tsc -p tsconfig.electron.json --incremental --tsBuildInfoFile dist/.tsbuildinfo
  node scripts/sync-dist.js
  printf '%s\n' "$stamp" > "$stamp_file"
  printf '%s %s\n' "$tree_stamp" "$stamp" > "$tree_stamp_file"
}

# The tests of a run, by what it was given, in the checkout: run_vitest <run folder> <reporter> <no-cache> <arguments for a whole suite...>
run_vitest() {
  local dir="$1" reporter="$2" no_cache="$3"
  shift 3
  if [ -f "$dir/related.json" ]; then
    LANG=C.UTF-8 node scripts/run-related-tests.mjs "$dir/results.json" "$reporter" < "$dir/related.json"
  elif [ -f "$dir/argv.json" ]; then
    # The arguments stay a list from end to end: no shell here ever reads them.
    LANG=C.UTF-8 node -e '
      const { spawnSync } = require("child_process");
      const [file, noCache, results, reporter] = process.argv.slice(1);
      const list = readArgv(file);
      const args = ["node_modules/vitest/vitest.mjs", "run", ...list, ...(noCache === "1" ? ["--no-cache"] : []),
        "--reporter=default", `--reporter=${reporter}`, `--outputFile.json=${results}`];
      const run = spawnSync(process.execPath, args, { stdio: "inherit" });
      process.exit(run.status ?? 1);
      '"$READ_ARGV_JS" "$dir/argv.json" "$no_cache" "$dir/results.json" "$reporter"
  else
    # Same arguments as runVitest() in scripts/run-tests-quiet.js. The worker count is chosen once, so a whole suite
    # started beside another one needs a minimum: on a single worker it can't finish in the Plan Queue's 45 minutes.
    AIO_TEST_MIN_FORKS=3 LANG=C.UTF-8 node node_modules/vitest/vitest.mjs "$@" \
      --reporter=default "--reporter=$reporter" "--outputFile.json=$dir/results.json"
  fi
}

# Runs inside a held slot. Output goes to the run's log, which `run` streams back.
cmd_slot_job() {
  local slot="$1" dir="$2" commit="$3" ci="$4" no_cache="$5" waited="$6"
  local work="$HOME_OF_PROJECT/slots/$slot/repo"
  echo "[remote checks] slot $slot on $(hostname)"

  mkdir -p "$work" || setup_failed "$dir" 'could not make the checkout folder'
  cd "$work" || setup_failed "$dir" 'could not open the checkout folder'
  # For the Mac's clean-up after the run: which checkout it worked in.
  pwd -P > "$dir/work"
  [ -d .git ] || git init -q || setup_failed "$dir" 'could not make the checkout'
  git fetch -q "$REPO" "refs/snapshots/$commit" || setup_failed "$dir" 'could not read the snapshot'
  git checkout -q --force --detach FETCH_HEAD || setup_failed "$dir" 'could not check out the snapshot'
  # This repository's own runs keep the compiled dist between runs (see build_dist); a recipe's project has none.
  local keep=(-e node_modules)
  [ -n "$PROJECT" ] || keep+=(-e dist)
  git clean -ffdxq "${keep[@]}" || setup_failed "$dir" 'could not clean the checkout'

  local tree version lock
  tree="$(git rev-parse 'HEAD^{tree}')"
  [ -z "$PROJECT" ] || load_recipe || setup_failed "$dir" 'this repository has no recipe here'
  version="${NODE_VERSION:-$(cat "${NODE_FILE:-.nvmrc}" 2>/dev/null)}"
  [ -n "$version" ] || setup_failed "$dir" 'the snapshot has no Node version file'
  ensure_node "$version" || setup_failed "$dir" 'could not fetch the Node version'
  lock="$(sha256 "${LOCK_FILE:-package-lock.json}" 2>/dev/null | cut -d' ' -f1)"

  if [ -n "$PROJECT" ]; then
    project_job "$slot" "$dir" "$tree" "$lock" "$work" "$waited"
    return
  fi

  local stamp_file="$BASE/slots/$slot/install-stamp" stamp
  stamp="$(install_stamp)"
  if [ "$stamp" != "$(cat "$stamp_file" 2>/dev/null)" ]; then
    echo "[remote checks] installing packages"
    rm -f "$stamp_file"
    bash scripts/ci-npm-ci.sh || setup_failed "$dir" 'npm ci failed'
    printf '%s\n' "$stamp" > "$stamp_file"
  fi

  if [ -f "$dir/checks.list" ]; then
    [ "$ci" = 1 ] && export CI=1
    # The checks build dist themselves, so what is kept here no longer matches its stamp.
    rm -rf dist "$BASE/slots/$slot/dist-stamp" "$BASE/slots/$slot/dist-tree-stamp"
    checks_job "$dir" "$tree" "$lock" "$work" "$waited"
    return
  fi

  build_dist "$slot"

  echo "[remote checks] running tests"
  # scripts/run-tests-quiet.js makes this on the Mac, and specs create temporary folders in it.
  mkdir -p _scratch
  local args=(run)
  [ "$no_cache" = 1 ] && { args+=(--no-cache); export AIO_TEST_NO_CACHE=1; }
  [ "$ci" = 1 ] && export CI=1
  local code
  # Let vitest.pool.ts size workers from this machine's spare capacity, including other occupied slots. Only the whole
  # suite below sets a minimum, so a run of named or related files started from inside one (as this script's own spec
  # is, in a whole suite here) doesn't inherit that suite's.
  unset AIO_TEST_MIN_FORKS
  local reporter=json
  [ -f "$dir/reporter.mjs" ] && reporter="$dir/reporter.mjs"
  if [ -f "$dir/redact-output.js" ]; then
    run_vitest "$dir" "$reporter" "$no_cache" "${args[@]}" 2>&1 | node "$dir/redact-output.js"
    code="${PIPESTATUS[0]}"
  else
    run_vitest "$dir" "$reporter" "$no_cache" "${args[@]}"
    code=$?
  fi
  write_result "$dir" ok '' "$code" "$tree" "$(node -v)" "$lock" "$work" "$waited"
}

# Runs each listed check in turn, every one whatever fails, as the Mac would. Each one's output
# streams back and is kept, and results.json holds every check's exit code, time and output.
checks_job() {
  local dir="$1" tree="$2" lock="$3" work="$4" waited="$5"
  local check index=0 first_failure=0 code started
  while IFS= read -r check; do
    index=$((index + 1))
    echo "[remote checks] check $index: $check"
    started="$(now_ms)"
    LANG=C.UTF-8 bash -c "$check" < /dev/null 2>&1 | tee "$dir/check-$index.log"
    code="${PIPESTATUS[0]}"
    printf '%s %s\n' "$code" "$(($(now_ms) - started))" > "$dir/check-$index.status"
    [ "$first_failure" -ne 0 ] || [ "$code" -eq 0 ] || first_failure="$code"
  done < "$dir/checks.list"
  # The last 1,000,000 characters of each check's output, under the note saved-output.js has when there was more: what the
  # Mac keeps from a check run there. No character takes more than four bytes.
  node -e '
    const fs = require("fs");
    const dir = process.argv[1];
    const checks = fs.readFileSync(dir + "/checks.list", "utf8").split("\n").filter(Boolean);
    process.stdout.write(JSON.stringify(checks.map((command, at) => {
      const [exitCode, durationMs] = fs.readFileSync(`${dir}/check-${at + 1}.status`, "utf8").trim().split(" ").map(Number);
      const log = fs.readFileSync(`${dir}/check-${at + 1}.log`);
      const end = log.subarray(-4000000).toString("utf8");
      const cut = log.length > 4000000 || end.length > 1000000;
      const output = `${cut ? "[Part of this was too long to keep.]\n" : ""}${end.slice(-1000000)}`;
      return { command, exitCode, durationMs, output };
    })));
  ' "$dir" > "$dir/results.json" || setup_failed "$dir" 'could not write the check results'
  write_result "$dir" ok '' "$first_failure" "$tree" "$(node -v)" "$lock" "$work" "$waited" "$index"
}

# Shared by both ways of passing arguments on: reads the run's JSON list, refusing anything but strings.
READ_ARGV_JS='
function readArgv(file) {
  let list;
  try { list = JSON.parse(require("fs").readFileSync(file, "utf8")); } catch { list = null; }
  if (!Array.isArray(list) || !list.every(arg => typeof arg === "string")) {
    console.error("[remote checks] the run arguments are not a list of strings");
    process.exit(2);
  }
  return list;
}
'

# For a recipe: runs the command given, then the run's arguments from ARGV_FILE, as one list with no shell between.
run_with_argv() {
  node -e '
    const { spawnSync } = require("child_process");
    const [file, command, ...rest] = process.argv.slice(1);
    const run = spawnSync(command, [...rest, ...readArgv(file)], { stdio: "inherit" });
    process.exit(run.status ?? 1);
    '"$READ_ARGV_JS" "$ARGV_FILE" "$@"
}

# For a recipe with files that stay on the Mac: like run_with_argv, but a folder or pattern the Mac named becomes the test
# files in it, and a run naming no files gets the recipe's own list, all without the files matching the pattern given.
# What names a file follows the runners' own rule: anything shaped like a path or a pattern, or a path that exists.
# Usage: run_with_argv_leaving_out <pattern> <own list, one a line> <command...>
run_with_argv_leaving_out() {
  node -e '
    const { spawnSync } = require("child_process");
    const fs = require("fs");
    const path = require("path");
    const [file, leaveOut, ownList, command, ...rest] = process.argv.slice(1);
    const left = new RegExp(leaveOut);
    const kept = found => !left.test(found);
    const testFile = /\.test\.[cm]?[jt]s$/;
    const filesIn = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : filesIn(at);
      return testFile.test(entry.name) ? [at] : [];
    });
    const namesFiles = arg => !arg.startsWith("-") && (/[*?[{/]|\.[cm]?[jt]s$/.test(arg) || fs.existsSync(arg));
    const argv = readArgv(file);
    const named = argv.some(namesFiles);
    const expanded = argv.flatMap((arg) => {
      if (!namesFiles(arg)) return [arg];
      if (/[*?[{]/.test(arg)) return fs.globSync(arg).filter(kept).sort();
      if (fs.existsSync(arg) && fs.statSync(arg).isDirectory()) return filesIn(arg).filter(kept).sort();
      return kept(arg) ? [arg] : [];
    });
    const list = named ? expanded : [...expanded, ...ownList.split("\n").filter(Boolean).filter(kept)];
    if (!list.some(namesFiles)) {
      console.log("[remote checks] nothing to run here: the files named only run on the Mac");
      process.exit(0);
    }
    const run = spawnSync(command, [...rest, ...list], { stdio: "inherit" });
    process.exit(run.status ?? 1);
    '"$READ_ARGV_JS" "$ARGV_FILE" "$@"
}

# Installs once per lockfile, then runs the project's own quiet runner, which prints what a person
# would read. It's the run's exit code that counts, and a test count proves tests really ran.
project_job() {
  local slot="$1" dir="$2" tree="$3" lock="$4" work="$5" waited="$6"
  local stamp_file="$HOME_OF_PROJECT/slots/$slot/install-stamp-$SUITE" stamp
  # The recipe counts too: changing how a project installs has to take effect.
  stamp="$( (cat $INSTALL_INPUTS 2>/dev/null; declare -f recipe_install) | sha256 | cut -d' ' -f1)-$(node -v)"
  if [ "$stamp" != "$(cat "$stamp_file" 2>/dev/null)" ]; then
    echo "[remote checks] installing packages"
    rm -f "$stamp_file"
    recipe_install > "$dir/install.log" 2>&1 || { tail -n 30 "$dir/install.log"; setup_failed "$dir" 'the install failed'; }
    printf '%s\n' "$stamp" > "$stamp_file"
  fi
  echo "[remote checks] running tests"
  ARGV_FILE=
  [ -f "$dir/argv.json" ] && ARGV_FILE="$dir/argv.json"
  recipe_test
  local code=$?
  # A failure's detail is in the project's own log, which is gone once the next run cleans up.
  if [ "$code" -ne 0 ]; then
    echo '[remote checks] full log follows'
    cat "$RECIPE_LOG" 2>/dev/null
  fi
  write_result "$dir" ok '' "$code" "$tree" "$(node -v)" "$lock" "$work" "$waited" "$(recipe_test_count)"
}

# Slot names, the ones whose kept dist was built from the compiled files `want` first. A slot counts only while its tree stamp
# names the full stamp it still has (see build_dist). Each slot goes into exactly one of the two lists, so a stamp that changes
# meanwhile (another run finishing its build) can never leave a slot out.
order_slots_by_dist() {
  local want="$1" slot pair same="" other=""
  for slot in $SLOT_NAMES; do
    pair="$(cat "$BASE/slots/$slot/dist-tree-stamp" 2>/dev/null)"
    if [ "$pair" = "$want $(cat "$BASE/slots/$slot/dist-stamp" 2>/dev/null)" ]; then
      same="$same $slot"
    else
      other="$other $slot"
    fi
  done
  echo "$same $other"
}

# The run's main program: waits for a free slot, holding nothing while it waits.
cmd_job() {
  local dir="$1" commit="$2" ci="$3" no_cache="$4"
  local started deadline slot code announced=0
  started="$(date +%s)"
  deadline=$((started + SLOT_WAIT_SECONDS))
  mkdir -p "$BASE/slots"
  # This repository's own runs try first the slot whose kept dist was built from the same compiled files, so a repeat run
  # (another spec from the same queue copy, say) finds "dist is current" instead of compiling again. A busy slot is skipped as ever.
  # A run of the checks deletes its slot's dist before it builds, so it takes slots in the usual order.
  local want="" slot_order="$SLOT_NAMES"
  [ -z "$PROJECT" ] && [ ! -f "$dir/checks.list" ] &&
    want="$(dist_inputs "$commit" --git-dir "$REPO" 2>/dev/null | sha256 | cut -d' ' -f1)"
  while :; do
    [ -n "$want" ] && slot_order="$(order_slots_by_dist "$want")"
    for slot in $slot_order; do
      with_lock "$BASE/slots/$slot.lock" \
        bash "$SELF" slot-job "$slot" "$dir" "$commit" "$ci" "$no_cache" "$(($(date +%s) - started))"
      code=$?
      [ "$code" -eq "$BUSY" ] || return 0
    done
    if [ "$(date +%s)" -ge "$deadline" ]; then
      write_result "$dir" no-slot '' 1 '' '' '' ''
      return 0
    fi
    [ "$announced" = 1 ] || { echo "[remote checks] waiting for a free slot"; announced=1; }
    sleep 2
  done
}

# The only commands `checks` will run, exactly as written. scripts/remote-checks/checks.js has the same list.
known_check() {
  case "$1" in
    'npx tsc --noEmit' | 'npm run typecheck' | 'npm run typecheck:spec' | 'npm run lint' | 'npm run check:ts-max-loc' | \
    'npm run check:ui-hints' | 'npm run build:main' | 'npm run build:worker-agent' | 'npm run build:renderer') return 0 ;;
    *) return 1 ;;
  esac
}

# Refuses the whole list if one line isn't a known check, so nothing runs that the Mac didn't mean.
cmd_checks() {
  local dir="$RUNS/$1" list check count=0
  list="$(cat)" || exit 1
  while IFS= read -r check; do
    [ -n "$check" ] || continue
    known_check "$check" || { echo "remote-run.sh: not a known check: $check" >&2; exit 4; }
    count=$((count + 1))
  done <<< "$list"
  [ "$count" -gt 0 ] || { echo 'remote-run.sh: no checks given' >&2; exit 4; }
  mkdir -p "$dir" || exit 1
  printf '%s\n' "$list" | grep -v '^$' > "$dir/checks.list" || exit 1
}

cmd_related() {
  mkdir -p "$RUNS/$1" || exit 1
  cat > "$RUNS/$1/related.json" || exit 1
}

cmd_argv() {
  mkdir -p "$RUNS/$1" || exit 1
  cat > "$RUNS/$1/argv.json" || exit 1
}

cmd_reporter() {
  mkdir -p "$RUNS/$1" || exit 1
  cat > "$RUNS/$1/reporter.mjs" || exit 1
}

cmd_redactor() {
  mkdir -p "$RUNS/$1" || exit 1
  cat > "$RUNS/$1/redact-output.js" || exit 1
}

# A child that starts a session of its own leaves the run's group. Once the run ends, any of ours
# that nothing owns any more (its parent is launchd) and that works inside the run's checkout goes too:
# tests that detach children do it from there.
# One lsof call for every process's folder: asking per process took 84 s on a Mac with 849 of them,
# since every app counts (launchd is every app's parent).
sweep_orphans() {
  local work="$1" orphans pid
  [ -n "$work" ] || return 0
  orphans=" $(pgrep -U "$(id -u)" -P 1 2>/dev/null | tr '\n' ' ') "
  lsof -a -u "$(id -u)" -d cwd -Fpn 2>/dev/null |
    awk -v work="$work" '/^p/ { pid = substr($0, 2) } /^n/ { path = substr($0, 2); if (path == work || index(path, work "/") == 1) print pid }' |
    while read -r pid; do
      case "$orphans" in *" $pid "*) kill -KILL "$pid" 2>/dev/null ;; esac
    done
}

# The run leads a new process group, so one signal to the group stops everything it started. It is
# stopped when the connection closes, or at the time limit, and anything left once it ends goes too.
# The group id is the run's own process id, which the system could hand out again once the group is
# gone; the `finished` marker stops a late watcher signalling a stranger.
run_on_mac() {
  local dir="$1" commit="$2" ci="$3" no_cache="$4"
  perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' \
    bash "$SELF" job "$dir" "$commit" "$ci" "$no_cache" >> "$dir/out.log" 2>&1 < /dev/null &
  local run_pid=$!
  stop_group() {
    [ -e "$dir/finished" ] && return
    kill -TERM -- "-$run_pid" 2>/dev/null
    sleep 10
    [ -e "$dir/finished" ] || kill -KILL -- "-$run_pid" 2>/dev/null
  }

  exec 3<&0
  ( cat <&3 >/dev/null; stop_group ) >/dev/null 2>&1 &
  exec 3<&-
  # Stopped when the run ends, taking its sleep with it.
  ( trap 'kill "$timer" 2>/dev/null; exit 0' TERM; sleep "$RUN_LIMIT_SECONDS" & timer=$!; wait "$timer"; stop_group ) >/dev/null 2>&1 &
  local limit_pid=$!

  tail -n +1 -f "$dir/out.log" &
  local tail_pid=$!
  # Once the connection has gone, bash's own "Terminated" line for the stopped run would end this script before it
  # tidies up, leaving tail behind for good. Set after everything above has started, so none of it inherits this.
  trap '' PIPE
  wait "$run_pid"
  # Leftovers in the group go, then tail gets a moment to pass on the last lines.
  kill -KILL -- "-$run_pid" 2>/dev/null
  sweep_orphans "$(cat "$dir/work" 2>/dev/null)"
  touch "$dir/finished"
  kill "$limit_pid" 2>/dev/null
  sleep 1
  kill "$tail_pid" 2>/dev/null
  wait "$tail_pid" 2>/dev/null
}

cmd_run() {
  local id="$1" commit="$2" ci="$3" no_cache="$4"
  local dir="$RUNS/$id" unit="harness-run-$id"
  mkdir -p "$dir"
  : > "$dir/out.log"

  if [ "$MAC" = 1 ]; then
    run_on_mac "$dir" "$commit" "$ci" "$no_cache"
  else
    # A scope, not a service: a service's manager adopts orphans, whereas tests expect what a
    # normal login gives them, which is process 1. leftover-process-sweeper.real.spec.ts needs this.
    systemd-run --user --scope --quiet --collect --unit="$unit" \
      -p KillMode=control-group -p TimeoutStopSec=10 -p "RuntimeMaxSec=$RUN_LIMIT_SECONDS" \
      bash "$SELF" job "$dir" "$commit" "$ci" "$no_cache" >> "$dir/out.log" 2>&1 < /dev/null &
    local run_pid=$!

    # Bash gives background jobs /dev/null as stdin, so the watcher needs its own copy of the real one.
    exec 3<&0
    ( cat <&3 >/dev/null; systemctl --user stop "$unit.scope" ) >/dev/null 2>&1 &
    exec 3<&-

    tail -n +1 -f --pid="$run_pid" "$dir/out.log"
    wait "$run_pid"
    # A finished run can still leave detached children behind.
    systemctl --user stop "$unit.scope" 2>/dev/null
  fi

  if [ -f "$dir/result" ]; then
    printf '%s%s\n' "$RESULT_PREFIX" "$(cat "$dir/result")"
  else
    printf '%s{"status":"setup-failed","reason":"the run stopped before it finished","exit":1}\n' "$RESULT_PREFIX"
  fi
  # A project's report stays with its own runner, so nothing will come to fetch this.
  [ -z "$PROJECT" ] || rm -rf "$dir"
}

# Every repository that may run here, by the names in scripts/remote-checks/projects.js. Anything
# else is refused. Each one sets NODE_FILE, LOCK_FILE, INSTALL_INPUTS and RECIPE_LOG, and defines
# recipe_install, recipe_test and recipe_test_count. AIO_REMOTE_CHECKS=off stops a project's runner sending itself here.
# When the Mac named files or other arguments, ARGV_FILE holds them and recipe_test passes them on in place of its own
# list, through run_with_argv, never through a shell.
load_recipe() {
  case "$PROJECT/$SUITE" in
    work-finding/desk)
      NODE_FILE=apps/desk/.nvmrc
      LOCK_FILE=apps/desk/package-lock.json
      INSTALL_INPUTS='apps/desk/package-lock.json apps/desk/package.json apps/radar/package-lock.json'
      # Desk's tests load Radar's native addon.
      recipe_install() { npm --prefix apps/radar ci && npm --prefix apps/desk ci && (cd apps/desk && npx playwright install chromium chromium-headless-shell); }
      # panelLayoutCss measures pixels with the system font, and the Mac's isn't here, so it stays
      # on the Mac. Its runner holds to 4 files at a time for the Mac's sake. This machine has room.
      # The usual umask here lets a group write, which the installer tests rightly refuse.
      recipe_test() {
        if [ -n "$ARGV_FILE" ]; then
          (umask 022 && cd apps/desk && AIO_REMOTE_CHECKS=off run_with_argv_leaving_out '/panelLayoutCss\.test\.ts$' \
            "$(ls test/unit/*.test.ts test/unit/*.test.mjs work-finder/*.test.mjs)" npm run test:quiet -- --test-concurrency=8)
          return
        fi
        (umask 022 && cd apps/desk && AIO_REMOTE_CHECKS=off npm run test:quiet -- --test-concurrency=8 \
          $(ls test/unit/*.test.ts test/unit/*.test.mjs work-finder/*.test.mjs | grep -v '/panelLayoutCss\.test\.ts$'))
      }
      RECIPE_LOG=apps/desk/_scratch/test-run.log
      recipe_test_count() { sed -n 's/^# tests \([0-9][0-9]*\)$/\1/p' "$RECIPE_LOG" 2>/dev/null | tail -n 1 | grep . || echo 0; }
      ;;
    work-finding/desk-web)
      # Desk's web front end, tested with Jest. It has no Node file of its own and runs on Desk's Node. Its shared
      # contracts package resolves zod from Desk's packages, so Desk installs first.
      NODE_FILE=apps/desk/.nvmrc
      LOCK_FILE=apps/desk/web/package-lock.json
      INSTALL_INPUTS='apps/desk/package-lock.json apps/desk/package.json apps/desk/web/package-lock.json apps/desk/web/package.json'
      recipe_install() { npm --prefix apps/desk ci && npm --prefix apps/desk/web ci; }
      recipe_test() {
        rm -f apps/desk/web/_scratch/jest-results.json
        if [ -n "$ARGV_FILE" ]; then
          (umask 022 && cd apps/desk/web && AIO_REMOTE_CHECKS=off run_with_argv npm run test:quiet --)
        else
          (umask 022 && cd apps/desk/web && AIO_REMOTE_CHECKS=off npm run test:quiet)
        fi
      }
      RECIPE_LOG=apps/desk/web/_scratch/jest-run.log
      recipe_test_count() { node -p 'require(process.argv[1]).numTotalTests' "$PWD/apps/desk/web/_scratch/jest-results.json" 2>/dev/null | grep . || echo 0; }
      ;;
    work-finding/radar)
      NODE_FILE=apps/radar/.nvmrc
      LOCK_FILE=apps/radar/package-lock.json
      INSTALL_INPUTS='apps/radar/package-lock.json apps/radar/package.json'
      recipe_install() { npm --prefix apps/radar ci; }
      recipe_test() {
        rm -f apps/radar/_scratch/test-results.json
        if [ -n "$ARGV_FILE" ]; then
          (umask 022 && cd apps/radar && AIO_REMOTE_CHECKS=off run_with_argv npm run test:quiet --)
        else
          (umask 022 && cd apps/radar && AIO_REMOTE_CHECKS=off npm run test:quiet)
        fi
      }
      RECIPE_LOG=apps/radar/_scratch/test-run.log
      recipe_test_count() { node -p 'require(process.argv[1]).numTotalTests' "$PWD/apps/radar/_scratch/test-results.json" 2>/dev/null | grep . || echo 0; }
      ;;
    work-finding/runner)
      # No Node file of its own (its package asks for 24.x), so it runs on Desk's.
      NODE_FILE=apps/desk/.nvmrc
      LOCK_FILE=apps/runner/package-lock.json
      INSTALL_INPUTS='apps/runner/package-lock.json apps/runner/package.json'
      recipe_install() { npm --prefix apps/runner ci; }
      recipe_test() {
        rm -f apps/runner/_scratch/test-run.log
        if [ -n "$ARGV_FILE" ]; then
          (umask 022 && cd apps/runner && AIO_REMOTE_CHECKS=off run_with_argv npm run test:quiet --)
        else
          (umask 022 && cd apps/runner && AIO_REMOTE_CHECKS=off npm run test:quiet)
        fi
      }
      RECIPE_LOG=apps/runner/_scratch/test-run.log
      recipe_test_count() { sed -n 's/^# tests \([0-9][0-9]*\)$/\1/p' "$RECIPE_LOG" 2>/dev/null | tail -n 1 | grep . || echo 0; }
      ;;
    undistilled/all)
      # Its backend tests are built for macOS, so it is unknown anywhere else.
      [ "$MAC" = 1 ] || return 1
      NODE_FILE=.nvmrc
      LOCK_FILE=package-lock.json
      INSTALL_INPUTS='package-lock.json package.json'
      recipe_install() { npm ci --no-audit --no-fund; }
      # Its runner names each run's log by time and ends by printing the path; its own tests start nested runs that
      # leave more, so the printed one is this run's. Its report sits beside it.
      recipe_test() {
        rm -f _scratch/vitest-* _scratch/test-machine-run.*
        mkdir -p _scratch
        AIO_REMOTE_CHECKS=off npm run test:quiet 2>&1 | tee _scratch/test-machine-run.out
        local code=${PIPESTATUS[0]} log
        log="$(sed -n 's/.*Full log: \(.*\.log\)$/\1/p' _scratch/test-machine-run.out | tail -n 1)"
        if [ -n "$log" ]; then
          cp "$log" "$RECIPE_LOG" 2>/dev/null
          cp "${log%.log}.json" _scratch/test-machine-run.json 2>/dev/null
        fi
        return "$code"
      }
      RECIPE_LOG=_scratch/test-machine-run.log
      recipe_test_count() { node -p 'require(process.argv[1]).numTotalTests' "$PWD/_scratch/test-machine-run.json" 2>/dev/null | grep . || echo 0; }
      ;;
    lantern-hq/check)
      # The project's own checklist: install everything, then `npm run check`. It has no Node file, only ">=24".
      # Its browser tests give the MacBook's results only on another Mac (see projects.js), so it is unknown elsewhere.
      [ "$MAC" = 1 ] || return 1
      NODE_VERSION=24
      LOCK_FILE=server/package-lock.json
      INSTALL_INPUTS='package.json server/package-lock.json server/package.json web/package-lock.json web/package.json website/package-lock.json website/package.json'
      recipe_install() {
        npm run install:all && (cd web && npx playwright install chromium chromium-headless-shell) \
          && (cd website && npx playwright install chromium chromium-headless-shell)
      }
      recipe_test() {
        local code
        mkdir -p _scratch
        (umask 022 && AIO_REMOTE_CHECKS=off npm run check) > "$RECIPE_LOG" 2>&1
        code=$?
        # All of a failure: the queue compares it with main's, and part of one could pass a new failure off as an old one.
        if [ "$code" -eq 0 ]; then echo "$(recipe_test_count) tests passed"; else cat "$RECIPE_LOG"; fi
        return "$code"
      }
      RECIPE_LOG=_scratch/check-run.log
      # Every suite's own total: the server's "All N tests passed", the unit tests' "Tests  N passed" and the browser
      # tests' "N passed (". A check that stops before any tests has none, and its failure still counts.
      recipe_test_count() {
        sed $'s/\x1b\\[[0-9;]*m//g' "$RECIPE_LOG" 2>/dev/null | awk '
          /^All [0-9]+ tests passed/ { n += $2 }
          /^ *Tests +.*[0-9]+ passed/ { for (i = 2; i <= NF; i++) if ($i == "passed") n += $(i - 1) }
          /^ *[0-9]+ passed \(/ { n += $1 }
          END { print n + 0 }'
      }
      ;;
    *) return 1 ;;
  esac
}

cmd_fetch() {
  local dir="$RUNS/$1"
  gzip -c "$dir/results.json" || exit 1
  rm -rf "$dir"
}

# ---- Harness copies for live tests (scripts/remote-checks/dev-app.js) ------------------------------------------------
# A live-test job's Harness copy runs here instead of on James's Mac: on the test Mac, or on the PC's Linux space with a
# screen of its own that nobody sees (a signed package needs a Mac). Each copy is named by its debugging port, which is
# unique per job, and lives in devapps/apps/<port>: a checkout of its own that shares one install per lock file with
# every other copy (devapps/installs/<stamp>), so Electron's native modules are built once. The copy's job leads its own
# process group, so stopping it stops its screens' server too, and it stops itself after DEVAPP_LIFETIME_SECONDS. Every
# start first removes copies whose job has ended, folder and all, so nothing is kept for long.
DEVAPPS="$BASE/devapps"
DEVAPP_LIMIT=3
DEVAPP_LIFETIME_SECONDS=14400
# `dev-app.js extend` can keep one copy longer (a real sign-in expiry can fall after four hours), but never past this long
# after the copy started, and the time limit looks at the copy's own record this often.
DEVAPP_MAX_LIFETIME_SECONDS=604800
DEVAPP_TIMER_POLL_SECONDS=30
DEVAPP_INSTALL_WAIT_SECONDS=1200
DEVAPP_READY_SECONDS=120
DEVAPP_SHELL_SECONDS=600
DEVAPP_DIR=

# ---- Windows desktop copies (mode windows; dev-app.js start --windows) ---------------------------------------------------
# This computer's SSH door opens in its Linux space (WSL), but the screen a person uses is Windows. A windows copy is built and
# run natively there, by Windows' own Node (node.exe, reached through WSL interop) through scripts/remote-checks/windows-copy.js,
# so navigator.platform is Win32 and the keyboard labels are Windows'. This job stays in WSL as its supervisor: the copy's
# control files (state, pid, log) are kept in devapps/apps/<port> as for any copy, so stopping, joining, status and the time limit
# work unchanged. The heavy files live under the Windows user's .aio-devapps. A process id of Windows' is never given to
# `kill` here: it would name some Linux process. Windows' side stops its own.
WIN_PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
WIN_NODE=
WIN_BASE=
WIN_BASE_W=

# Runs a Windows program, named by its full path here. Linux normally starts one directly, through a hook WSL registers
# (WSLInterop, or WSLInterop-late). The PC has lost that hook for hours at a time, and only root can put it back; the
# program the hook calls, /init, still starts Windows programs without it. The two paths are set only by the tests.
run_windows() {
  local launcher="${AIO_WSL_LAUNCHER:-/init}" hooks="${AIO_WSL_HOOKS:-/proc/sys/fs/binfmt_misc}"
  if [ -x "$launcher" ] && [ "$(head -c 2 -- "$1" 2> /dev/null | tr -d '\0')" = MZ ] && ! ls "$hooks"/WSLInterop* > /dev/null 2>&1; then
    "$launcher" "$1" "$@"
  else
    "$@"
  fi
}

windows_available() {
  [ "$MAC" != 1 ] && grep -qi microsoft /proc/version 2> /dev/null && [ -x "$WIN_PS" ]
}

# Sets WIN_NODE and WIN_BASE (as this Linux space sees them) and WIN_BASE_W (as Windows does). Windows' Node is the one
# its PATH finds; the answer is kept in devapps/windows.env while that file still names a program that exists.
windows_setup() {
  local cache="$DEVAPPS/windows.env" home_w node_w answer
  [ -n "$WIN_BASE" ] && return 0
  if [ -f "$cache" ]; then
    { IFS= read -r home_w; IFS= read -r node_w; } < "$cache"
    [ -x "$node_w" ] || { home_w=; node_w=; }
  fi
  if [ -z "${home_w:-}" ] || [ -z "${node_w:-}" ]; then
    windows_available || return 1
    answer="$(cd /mnt/c && run_windows "$WIN_PS" -NoProfile -NonInteractive -Command '[Environment]::GetFolderPath("UserProfile"); (Get-Command node.exe -ErrorAction Stop).Source' 2> /dev/null | tr -d '\r')"
    home_w="$(printf '%s\n' "$answer" | sed -n 1p)"
    node_w="$(wslpath -u "$(printf '%s\n' "$answer" | sed -n 2p)" 2> /dev/null)"
    [ -n "$home_w" ] && [ -x "$node_w" ] || return 1
    mkdir -p "$DEVAPPS" && printf '%s\n%s\n' "$home_w" "$node_w" > "$cache"
  fi
  WIN_NODE="$node_w"
  WIN_BASE_W="$home_w\\.aio-devapps"
  WIN_BASE="$(wslpath -u "$WIN_BASE_W")"
}

# Runs Windows' Node with Windows paths as arguments. From a Windows folder, since cmd.exe-style programs refuse a Linux one.
win_node() {
  ( cd /mnt/c && run_windows "$WIN_NODE" "$@" )
}

# devapp_win <copy dir here> <command> [arguments]: windows-copy.js from the copy's Windows folder, if the copy has one.
devapp_win() {
  local dir="$1" name windir
  shift
  name="${dir##*/}"
  windows_setup || return 0
  windir="$WIN_BASE/apps/$name"
  [ -f "$windir/windows-copy.js" ] || return 0
  win_node "$WIN_BASE_W\\apps\\$name\\windows-copy.js" "$1" "$WIN_BASE_W\\apps\\$name" "${@:2}"
}

# The Windows folder a copy's data lives in, named from its /tmp/aio-lt- name: kept when the copy stops, as on Linux.
devapp_win_data_name() {
  local name="${1#/tmp/}"
  printf '%s' "${name//\//_}"
}

# A port is written one way only (no leading zero), since its lock, folders and markers are all named from the text, and
# 09763 would otherwise take a different lock from 9763 for the same Windows worker.
devapp_port_ok() {
  case "$1" in '' | 0* | *[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1024 ] && [ "$1" -le 65535 ]
}

devapp_dir() { printf '%s/apps/%s' "$DEVAPPS" "$1"; }

devapp_state() { cat "$1/state" 2>/dev/null || echo none; }

# Each start that makes a copy gives it a random job id, under the start lock. A port's folder is reused by the next copy, so
# whatever a start does to "its" copy once the lock is released (report it, stop it) is first checked against this id: a
# copy that another start has since replaced is never that start's to stop. A copy made before ids existed has none until a
# look at it or a start joining it gives it one (devapp_job_of).
devapp_new_job_id() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }
devapp_same_job() { [ "$(cat "$1/job" 2>/dev/null)" = "$2" ]; }
# The copy's job id, giving a copy made before ids existed one first. The new id is linked into place only if none is there
# yet (a link fails if the name exists), so two callers at once both end up reading the one that won.
devapp_job_of() {
  local tmp="$1/job.$$"
  if [ ! -s "$1/job" ]; then
    devapp_new_job_id > "$tmp" && ln "$tmp" "$1/job" 2>/dev/null
    rm -f "$tmp"
  fi
  cat "$1/job" 2>/dev/null
}
devapp_job_id_ok() {
  case "$1" in '' | *[!0-9a-f]*) return 1 ;; esac
  [ "${#1}" = 32 ]
}

# The job lives as long as the copy. Its id is checked against its command line, since after a restart of this Mac the
# same id may belong to something else. -ww: with no terminal, macOS's ps cuts the line at 79 columns.
devapp_alive() {
  local pid
  pid="$(cat "$1/pid" 2>/dev/null)"
  [ -n "$pid" ] && ps -ww -p "$pid" -o command= 2>/dev/null | grep -qE -- "devapp-job ${1##*/}\$"
}

# Every reason passed here is a fixed phrase from this file, so it never needs escaping. A start passes the job id of the copy
# it made or joined as $3 (32 hex digits), once it has one, so the launcher can clean up only that copy (devapp-stop <port> <job>).
devapp_result() {
  if [ -n "${3:-}" ]; then printf '%s{"status":"%s","reason":"%s","job":"%s"}\n' "$RESULT_PREFIX" "$1" "$2" "$3"
  else printf '%s{"status":"%s","reason":"%s"}\n' "$RESULT_PREFIX" "$1" "$2"; fi
}

# On a Mac Harness is opened through the app launcher (see devapp-job), so it isn't in the job's group, and it may start
# itself again under another id (a permission repair does). Every Harness opened for a copy, and nothing else, has the
# copy's checkout folder and its debugging port on its command line, in either order: on Linux, Chromium puts its own
# switches first and the folder last.
devapp_app_pids() {
  local mode executable
  mode="$(cat "$1/mode" 2>/dev/null || echo dev)"
  if [ "$mode" = windows ]; then devapp_win "$1" pids | tr -d '\r'; return 0; fi
  executable="$(cat "$1/executable" 2>/dev/null)"
  if [ "$mode" = packaged ]; then
    case "$executable" in "$1/repo/"*) ;; *) return 0 ;; esac
  fi
  ps -axo pid=,command= | awk -v mode="$mode" -v exe="$executable" -v work="$1/repo" -v port="--remote-debugging-port=${1##*/}" '
    { pid=$1; $1=""; sub(/^[[:space:]]+/, ""); command=$0;
      if (index(" " command " ", " " port " ") == 0) next;
      if (mode == "packaged" && index(command, exe " ") == 1) print pid;
      else if (mode == "dev" && index(" " command " ", " " work " ") > 0) print pid;
    }'
}

devapp_stop_app() {
  local pids waited=0
  if [ "$(cat "$1/mode" 2>/dev/null || echo dev)" = windows ]; then
    devapp_win "$1" stop
    while [ -n "$(devapp_app_pids "$1")" ] && [ "$waited" -lt 10 ]; do sleep 1; waited=$((waited + 1)); done
    return 0
  fi
  pids="$(devapp_app_pids "$1")"
  [ -n "$pids" ] || return 0
  kill -TERM $pids 2>/dev/null
  while [ -n "$(devapp_app_pids "$1")" ] && [ "$waited" -lt 10 ]; do sleep 1; waited=$((waited + 1)); done
  pids="$(devapp_app_pids "$1")"
  [ -z "$pids" ] || kill -KILL $pids 2>/dev/null
}

# The processes running this copy's pinned Codex: this user's, whose program is a file the job installed in its private
# pin folder (the native Codex, first word under codex-pin/node_modules/), or the Node the launcher runs (codex-pin/node-path)
# given exactly the package's entry (codex-pin/pin.json) as its script. A process that merely names the folder (a `cat`, an
# editor, a search) is not one of them.
devapp_codex_pin_pids() {
  local pin="$1/codex-pin" node entry
  [ -d "$pin" ] || return 0
  node="$(cat "$pin/node-path" 2>/dev/null)"
  entry="$(sed -n 's/.*"entry":"\([^"]*\)".*/\1/p' "$pin/pin.json" 2>/dev/null)"
  ps -ww -axo pid=,uid=,command= | awk -v uid="$(id -u)" -v native="$pin/node_modules/" -v node="$node" -v entry="$entry" '
    $2 == uid && index($3, "/../") == 0 &&
      (index($3, native) == 1 || (node != "" && entry != "" && $3 == node && $4 == entry)) { print $1 }'
}

# A pinned Codex the copy started runs detached from both the job's group and Harness (its broker is detached), so neither
# a signal to the group nor stopping Harness reaches it. Every way a copy ends (a stop, the job leaving, the time limit after
# the job was killed) calls this, while the copy's folder, which says what to look for, still exists.
devapp_stop_codex_pin() {
  local pids
  pids="$(devapp_codex_pin_pids "$1")"
  [ -z "$pids" ] || kill -KILL $pids 2>/dev/null
}

devapp_stop_dir() {
  local dir="$1" pid member waited=0
  [ -d "$dir" ] || return 0
  if devapp_alive "$dir"; then
    pid="$(cat "$dir/pid")"
    kill -TERM -- "-$pid" 2>/dev/null
    while devapp_alive "$dir" && [ "$waited" -lt 15 ]; do sleep 1; waited=$((waited + 1)); done
    devapp_alive "$dir" && kill -KILL -- "-$pid" 2>/dev/null
  fi
  # A job killed outright leaves the rest of its group (its time limit, say). While any of them lives the group's id
  # can't be reused, and each is checked as this copy's before it goes.
  pid="$(cat "$dir/pid" 2>/dev/null)"
  if [ -n "$pid" ]; then
    for member in $(pgrep -g "$pid" 2>/dev/null); do
      ps -ww -p "$member" -o command= 2>/dev/null | grep -qE -- "devapp-job ${dir##*/}\$|$dir/|^sleep $DEVAPP_TIMER_POLL_SECONDS\$" && kill -KILL "$member" 2>/dev/null
    done
  fi
  devapp_stop_app "$dir"
  winworker_stop_for_copy "$dir"
  sweep_orphans "$dir/repo"
  devapp_stop_codex_pin "$dir"
  if [ "$(cat "$dir/mode" 2>/dev/null || echo dev)" = windows ]; then
    devapp_win "$dir" remove || { echo "[dev app] the Windows folder for port ${dir##*/} could not be removed; it is left for the next start's tidy"; return 0; }
  fi
  rm -rf "$dir"
}

# Starts take turns, so the count of copies, the joining and the clean-up below see a settled set of folders. The lock
# names the start holding it; one whose holder has gone was left by a start that died, and only its holder unlocks it.
devapp_lock() {
  local tries=0 owner
  mkdir -p "$DEVAPPS" || return 1
  until mkdir "$DEVAPPS/start.lock" 2>/dev/null; do
    owner="$(cat "$DEVAPPS/start.lock/owner" 2>/dev/null)"
    # A lock with no owner yet is being taken: only one older than a minute was left half-made.
    if { [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; } ||
      { [ -z "$owner" ] && [ -n "$(find "$DEVAPPS/start.lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; }; then
      rm -rf "$DEVAPPS/start.lock"
    fi
    [ "$tries" -lt 600 ] || return 1
    sleep 0.2
    tries=$((tries + 1))
  done
  echo "$$" > "$DEVAPPS/start.lock/owner"
}

devapp_unlock() {
  [ "$(cat "$DEVAPPS/start.lock/owner" 2>/dev/null)" = "$$" ] && rm -rf "$DEVAPPS/start.lock"
  return 0
}

# Under the start lock: copies whose job has ended go, then any install that no live copy links to and that nothing
# has used for two days, and any install that failed part-way a day ago and that nobody is retrying.
devapp_tidy() {
  local dir install used
  for dir in "$DEVAPPS"/apps/*; do
    [ -d "$dir" ] && ! devapp_alive "$dir" && devapp_stop_dir "$dir"
  done
  for install in "$DEVAPPS"/installs/*/; do
    install="${install%/}"
    if [ ! -f "$install/done" ]; then
      [ -n "$(find "$install" -maxdepth 0 -mmin +1440 2>/dev/null)" ] && with_lock "$install.lock" true && rm -rf "$install" "$install.lock"
      continue
    fi
    [ -z "$(find "$install/used" -mmin -2880 2>/dev/null)" ] || continue
    used=0
    for dir in "$DEVAPPS"/apps/*; do
      [ "$(readlink "$dir/repo/node_modules" 2>/dev/null)" = "$install/repo/node_modules" ] && used=1
    done
    [ "$used" = 1 ] || rm -rf "$install" "$install.lock"
  done
  devapp_tidy_windows
  winworker_tidy_remote
}

# The same for the installs on Windows, once a windows copy has been made here. An install is unmarked first, so a clean-up
# cut short never leaves one that looks finished. Deleting takes a while, so Windows' own Node does it, apart from this start.
devapp_tidy_windows() {
  local install name used dir helper
  [ -f "$DEVAPPS/windows.env" ] && windows_setup || return 0
  for install in "$WIN_BASE"/installs/*/; do
    install="${install%/}"
    [ -d "$install" ] || continue
    name="${install##*/}"
    helper="$install/repo/scripts/remote-checks/windows-copy.js"
    if [ ! -f "$install/done" ]; then
      [ -n "$(find "$install" -maxdepth 0 -mmin +1440 2>/dev/null)" ] || continue
    else
      [ -z "$(find "$install/used" -mmin -2880 2>/dev/null)" ] || continue
      used=0
      for dir in "$DEVAPPS"/apps/*; do
        [ "$(cat "$dir/win-install" 2>/dev/null)" = "$name" ] && devapp_alive "$dir" && used=1
      done
      [ "$used" = 1 ] && continue
    fi
    with_lock "$DEVAPPS/win-install-$name.lock" true || continue
    rm -f "$install/done"
    if [ -f "$helper" ]; then
      ( win_node "$(wslpath -w "$helper")" remove "$(wslpath -w "$install")" > /dev/null 2>&1 & )
    else
      rm -rf "$install"
    fi
  done
}

# How long a copy may run: the standard limit, or what `devapp-extend` recorded in the copy's own folder. A record that is
# not a whole number of seconds between the standard limit and the longest allowed is ignored.
devapp_lifetime() {
  local seconds
  seconds="$(cat "$1/lifetime" 2>/dev/null)"
  case "$seconds" in '' | *[!0-9]*) seconds=$DEVAPP_LIFETIME_SECONDS ;; esac
  [ "${#seconds}" -le 6 ] || seconds=$DEVAPP_LIFETIME_SECONDS
  seconds=$((10#$seconds))
  if [ "$seconds" -lt "$DEVAPP_LIFETIME_SECONDS" ] || [ "$seconds" -gt "$DEVAPP_MAX_LIFETIME_SECONDS" ]; then seconds=$DEVAPP_LIFETIME_SECONDS; fi
  echo "$seconds"
}

devapp_ends_at() {
  local at
  at=$(($(cat "$1/started" 2>/dev/null || date +%s) + $(devapp_lifetime "$1")))
  if [ "$MAC" = 1 ]; then date -r "$at" +%H:%M; else date -d "@$at" +%H:%M; fi
}

# The launcher chooses a fresh identity per attempt. No queue action can adopt a copy found by port alone.
devapp_queue_owner_ok() {
  case "$1" in *[!a-f0-9-]*) return 1 ;; esac
  [ "${#1}" = 36 ]
}

devapp_owned_by() {
  [ ! -L "$1" ] && [ "$(cat "$1/queue-owner" 2>/dev/null)" = "$2" ] &&
    [ "$(cat "$1/data" 2>/dev/null)" = "/tmp/aio-lt-queue-$2-${1##*/}" ]
}

# devapp-start <port> <commit>, with the copy's data folder on stdin. Starts the copy, or joins one already starting or
# running from the same files for the same data folder, and streams its progress until it is ready or has failed. A
# live copy for another data folder belongs to another live test, so it is left alone; one for this data folder with
# other files, fake keys, Codex pin or sign-in folders, or on another port, is replaced, except by a start with sign-in folders,
# which is refused instead. The last line is the result.
cmd_devapp_start() {
  local port="$1" commit="$2" mode="${3:-dev}" unlock_signing="${4:-0}" fake_keys="${5:-none}" codex_pin="${7:-none}" data dir other running=0 tail_pid tree joining=0 worker= job replacing=0 earlier=
  devapp_port_ok "$port" || { echo 'remote-run.sh: the debugging port must be a number from 1024 to 65535' >&2; exit 4; }
  # "none" holds the owner's place, and the Codex pin's, when a later argument follows without one.
  local owner="${6:-}" sign_ins="${8:-}"
  [ "$owner" != none ] || owner=
  [ -z "$owner" ] || devapp_queue_owner_ok "$owner" || exit 4
  case "$commit" in '' | *[!0-9a-f]*) echo 'remote-run.sh: not a commit' >&2; exit 4 ;; esac
  case "$mode" in dev | packaged | windows) ;; *) echo 'remote-run.sh: invalid copy mode' >&2; exit 4 ;; esac
  case "$unlock_signing:$mode" in 0:* | 1:packaged) ;; *) echo 'remote-run.sh: signing unlock requires an owned packaged build' >&2; exit 4 ;; esac
  # Only these four words, in this order: the copy's launch environment is never anything the caller composes.
  case "$fake_keys:$mode" in none:* | anthropic:dev | openai:dev | anthropic,openai:dev) ;; *) echo 'remote-run.sh: fake keys are anthropic and/or openai, for a development copy only' >&2; exit 4 ;; esac
  # One exact Codex version (see `dev-app.js start --codex-pin`) or none, for a development copy only. Three plain numbers,
  # so nothing the caller composes reaches npm or a path.
  case "$codex_pin" in
    none) ;;
    *[!0-9.]* | *..* | *.*.*.*) echo 'remote-run.sh: the Codex pin is none or three plain numbers, such as 0.177.4' >&2; exit 4 ;;
    [0-9]*.[0-9]*.[0-9]*) ;;
    *) echo 'remote-run.sh: the Codex pin is none or three plain numbers, such as 0.177.4' >&2; exit 4 ;;
  esac
  case "$codex_pin:$mode" in none:* | *:dev) ;; *) echo 'remote-run.sh: a Codex pin is for a development copy only' >&2; exit 4 ;; esac
  [ -z "$sign_ins" ] || { devapp_sign_ins_ok "$sign_ins" && [ "$mode" = dev ] && [ -z "$owner" ]; } || { echo 'remote-run.sh: Claude sign-ins are one or two folder names, for a development copy that is not a queue copy' >&2; exit 4; }
  if [ "$unlock_signing" = 1 ]; then IFS= read -r data; else data="$(cat)"; fi
  # A folder of its own under /tmp, as the runbook gives each job: nothing else here is ever a copy's data.
  case "$data" in /tmp/aio-lt-?*) ;; *) echo 'remote-run.sh: the data folder must start /tmp/aio-lt-' >&2; exit 4 ;; esac
  case "$data" in *..* | *[!A-Za-z0-9._/-]*) echo 'remote-run.sh: the data folder name has characters it cannot have' >&2; exit 4 ;; esac
  if [ -n "$owner" ]; then
    [ "$mode" = dev ] && [ "$data" = "/tmp/aio-lt-queue-$owner-$port" ] || exit 4
  fi
  # Every send makes a new commit, even of the same files, so the files' tree is what says it is the same copy.
  tree="$(git -C "$REPO" rev-parse --verify --quiet "$commit^{tree}")" || { devapp_result failed 'the snapshot was not received'; return 0; }

  dir="$(devapp_dir "$port")"
  devapp_lock || { devapp_result busy 'another start here is taking too long'; return 0; }
  # Looked at under the lock, before anything here changes, so the folders are still there when a copy is replaced.
  # `refused` tells dev-app.js so, and carries no job id: nothing here is this start's to clean up.
  if [ -n "$sign_ins" ] && ! devapp_sign_ins_refusal "$sign_ins"; then
    devapp_unlock
    return 0
  fi
  if [ -n "$owner" ]; then
    if [ -f "$DEVAPPS/cancel-$owner" ] || [ -e "$data" ] || [ -L "$data" ] || [ -e "$DEVAPPS/winworker-$port.remote" ]; then
      devapp_unlock
      devapp_result taken 'this queue launch was cancelled or its folder or port is in use'
      return 0
    fi
    find "$DEVAPPS" -maxdepth 1 -name 'cancel-*' -type f -mtime +1 -delete 2>/dev/null
    if [ -e "$dir" ] || [ -L "$dir" ]; then
      devapp_unlock
      devapp_result taken 'another copy is on this port'
      return 0
    fi
  else
    # A queue launch must not tidy another test's files or workers.
    devapp_tidy
  fi
  if devapp_alive "$dir"; then
    if [ -f "$dir/queue-owner" ]; then
      devapp_unlock
      devapp_result taken 'this port belongs to a queue copy'
      return 0
    fi
    if [ "$(cat "$dir/data" 2>/dev/null)" != "$data" ]; then
      devapp_unlock
      devapp_result taken 'another live test already has a Harness copy on that debugging port'
      return 0
    fi
    if [ "$(cat "$dir/mode" 2>/dev/null || echo dev)" != "$mode" ]; then
      devapp_unlock
      devapp_result taken 'the existing copy uses a different package mode'
      return 0
    fi
    # The launch environment is fixed when Harness opens, so a copy with other fake keys, another Codex pin or other sign-ins
    # is not joined: like one with other files, it is replaced, or the start is refused (below).
    if [ "$(cat "$dir/tree" 2>/dev/null)" = "$tree" ] && [ "$(cat "$dir/fake-keys" 2>/dev/null || echo none)" = "$fake_keys" ] \
      && [ "$(cat "$dir/codex-pin-version" 2>/dev/null || echo none)" = "$codex_pin" ] \
      && [ "$(cat "$dir/claude-sign-ins" 2>/dev/null)" = "$sign_ins" ]; then
      joining=1
      # A copy made before job ids existed gets one now, so this start can clean up only it.
      devapp_job_of "$dir" > /dev/null
      [ -f "$dir/winworker" ] && worker=', with a disposable Windows worker'
      echo "[dev app] joining the copy already on port $port; it stops by itself at $(devapp_ends_at "$dir")$worker"
    else
      replacing=1
    fi
  fi
  if [ "$joining" = 0 ]; then
    # Everything that could turn this start away is looked at before any copy goes, so one turned away has stopped
    # nothing. A data folder belongs to one live test, and Harness runs once per data folder: a live copy of it on another
    # port is that test's earlier copy (a resumed job gets a new port), so it goes rather than block this one.
    for other in "$DEVAPPS"/apps/*; do
      if [ "$other" != "$dir" ] && devapp_alive "$other" && [ "$(cat "$other/data" 2>/dev/null)" = "$data" ]; then
        if [ -n "$owner" ] || [ -f "$other/queue-owner" ] || [ "$(cat "$other/mode" 2>/dev/null || echo dev)" != "$mode" ]; then
          devapp_unlock
          devapp_result taken 'the profile is already running in a different package mode'
          return 0
        fi
        earlier="$earlier ${other##*/}"
      fi
    done
    # A copy this start replaces has to stop before the new one builds, as both use the data folder (and, on one port, its
    # folder here), so a build that then fails leaves the test with no copy. A start with sign-in folders never replaces
    # one: it is turned away, changing nothing, and the test stops that copy itself first.
    if [ -n "$sign_ins" ] && { [ "$replacing" = 1 ] || [ -n "$earlier" ]; }; then
      [ "$replacing" = 0 ] || earlier="$port$earlier"
      for other in $earlier; do
        echo "[dev app] this data folder's copy on port $other here was left running; stop it with dev-app.js stop --port $other, then start again"
      done
      devapp_unlock
      devapp_result refused 'this data folder already has a copy here, which a start with sign-in folders never replaces'
      return 0
    fi
    # The copies this start replaces don't count, as they go before it builds.
    for other in "$DEVAPPS"/apps/*; do
      [ -d "$other" ] && devapp_alive "$other" || continue
      [ "$replacing" = 1 ] && [ "$other" = "$dir" ] && continue
      case " $earlier " in *" ${other##*/} "*) continue ;; esac
      running=$((running + 1))
    done
    if [ "$running" -ge "$DEVAPP_LIMIT" ]; then
      devapp_unlock
      devapp_result busy 'it already runs as many Harness copies as it takes'
      return 0
    fi
    if [ "$MAC" != 1 ] && [ "$mode" = packaged ]; then devapp_unlock; devapp_result failed 'a signed package needs a Mac'; return 0; fi
    if [ "$mode" = windows ] && ! windows_setup; then devapp_unlock; devapp_result failed 'a Windows desktop copy needs the Windows PC, and this computer is not it'; return 0; fi
    [ "$replacing" = 0 ] || devapp_stop_dir "$dir"
    for other in $earlier; do
      echo "[dev app] stopping this data folder's earlier copy on port $other"
      devapp_stop_dir "$(devapp_dir "$other")"
    done
    mkdir -p "$dir" "$DEVAPPS/installs" || { devapp_unlock; exit 1; }
    chmod 700 "$dir"
    if [ -n "$owner" ]; then
      printf '%s\n' "$owner" > "$dir/queue-owner" || { devapp_unlock; exit 1; }
    fi
    printf '%s\n' "$data" > "$dir/data"
    printf '%s\n' "$commit" > "$dir/commit"
    printf '%s\n' "$tree" > "$dir/tree"
    printf '%s\n' "$mode" > "$dir/mode"
    printf '%s\n' "$unlock_signing" > "$dir/unlock-signing"
    printf '%s\n' "$fake_keys" > "$dir/fake-keys"
    printf '%s\n' "$codex_pin" > "$dir/codex-pin-version"
    printf '%s\n' "$sign_ins" > "$dir/claude-sign-ins"
    rm -rf "$dir/codex-pin" "$dir/codex-pin.json"
    devapp_new_job_id > "$dir/job"
    # After the new id, before the launch: a tunnel opened for the copy that was here never reaches this one.
    devapp_end_holds "$port"
    date +%s > "$dir/started"
    echo building > "$dir/state"
    : > "$dir/log"
    # An explicitly supplied signing password remains only in this pipe. The owned job consumes it before building.
    if [ "$unlock_signing" = 1 ]; then exec 3<&0; else exec 3</dev/null; fi
    perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' bash "$SELF" devapp-job "$port" >> "$dir/log" 2>&1 <&3 &
    exec 3<&-
    echo $! > "$dir/pid"
    echo "[dev app] it stops by itself at $(devapp_ends_at "$dir") unless stopped sooner"
  fi
  job="$(cat "$dir/job" 2>/dev/null)"
  devapp_unlock

  tail -n +1 -f "$dir/log" &
  tail_pid=$!
  while [ "$(devapp_state "$dir")" = building ] && devapp_alive "$dir" && devapp_same_job "$dir" "$job"; do sleep 1; done
  sleep 1
  kill "$tail_pid" 2>/dev/null
  wait "$tail_pid" 2>/dev/null
  if [ -n "$owner" ] && ! devapp_owned_by "$dir" "$owner"; then
    devapp_result taken 'this queue copy no longer owns that port'
  elif ! devapp_same_job "$dir" "$job"; then
    devapp_result failed 'another start replaced this copy while it started' "$job"
  elif [ "$(devapp_state "$dir")" = ready ] && devapp_alive "$dir"; then
    devapp_ready_result "$dir" "$job"
  else
    devapp_result failed "$(cat "$dir/reason" 2>/dev/null || echo 'the copy stopped while starting')" "$job"
  fi
}

# Whether a pinned copy would accept its launcher now and it still answers as the pin (true without a pin). The saved
# read-back is from the build, so on its own it would let a joined copy pass after losing or changing the launcher. The
# rules are the app's own (codex-pin.js held), and its reason for refusing is printed.
devapp_codex_pin_held() {
  [ "$(cat "$1/codex-pin-version" 2>/dev/null || echo none)" = none ] && return 0
  "$(cat "$1/codex-pin/node-path" 2>/dev/null)" "$1/repo/scripts/remote-checks/codex-pin.js" held \
    "$1/codex-pin" "$(cat "$1/data" 2>/dev/null)" "$1/repo" 2>&1
}

# The ready line for the copy with job id $2, carrying that id like every result after it. A copy with a Codex pin adds what the
# job read back of it (codex-pin.js readback: fixed-form words and numbers only, so it needs no escaping), so dev-app.js can
# check both versions without asking the copy again, and stop only that copy if they differ. The held check runs outside the
# start lock, so a copy that fails it is stopped under the lock and only while it is still this job's: another start may have
# replaced it meanwhile.
devapp_ready_result() {
  local dir="$1" job="$2" readback
  if ! devapp_codex_pin_held "$dir"; then
    devapp_lock || { devapp_result failed 'the copy no longer held its pinned Codex, and another start here kept it from being stopped; stop it and start it again' "$job"; return 0; }
    if ! devapp_same_job "$dir" "$job"; then
      devapp_unlock
      devapp_result failed 'another start replaced this copy while it started' "$job"
      return 0
    fi
    devapp_stop_dir "$dir"
    devapp_unlock
    devapp_result failed 'the copy no longer held its pinned Codex, so it was stopped; start it again' "$job"
    return 0
  fi
  readback="$(cat "$dir/codex-pin.json" 2>/dev/null)"
  # Read before this check: a replacement deletes the folder before it writes a new id, so a match says the read was ours.
  if ! devapp_same_job "$dir" "$job"; then
    devapp_result failed 'another start replaced this copy while it started' "$job"
  elif [ -n "$readback" ]; then
    printf '%s{"status":"ready","reason":"","codexPin":%s,"job":"%s"}\n' "$RESULT_PREFIX" "$readback" "$job"
  else
    devapp_result ready '' "$job"
  fi
}

devapp_fail() {
  printf '%s\n' "$1" > "$DEVAPP_DIR/reason"
  echo "[dev app] $1"
  echo failed > "$DEVAPP_DIR/state"
  exit 1
}

# Leaving for any reason stops Harness, then the whole group: the screens' server and the time limit.
devapp_job_end() {
  trap - TERM
  devapp_stop_app "$DEVAPP_DIR"
  devapp_stop_codex_pin "$DEVAPP_DIR"
  winworker_stop_for_copy "$DEVAPP_DIR"
  [ "$(devapp_state "$DEVAPP_DIR")" = failed ] || echo stopped > "$DEVAPP_DIR/state"
  kill -TERM -- "-$$" 2>/dev/null
}

# devapp-install <install folder> <commit>: run under the install's lock. The install is a checkout of its own, so the
# project's postinstall (Electron's native modules) runs exactly as on any checkout.
cmd_devapp_install() {
  local install="$1" commit="$2"
  [ -f "$install/done" ] && return 0
  rm -rf "$install"
  mkdir -p "$install/repo" && cd "$install/repo" || return 1
  git init -q && git fetch -q "$REPO" "refs/snapshots/$commit" && git checkout -q --force --detach FETCH_HEAD || return 1
  echo '[dev app] installing packages (once for each lock file)'
  bash scripts/ci-npm-ci.sh > "$install/install.log" 2>&1 || { tail -n 30 "$install/install.log"; return 1; }
  touch "$install/done"
}

# devapp-win-install <install folder here> <commit>: run under the install's lock, like devapp-install but in Windows:
# the files go to the Windows folder and Windows' Node runs npm ci there, so the native modules are Windows' own.
cmd_devapp_win_install() {
  local install="$1" commit="$2"
  windows_setup || return 1
  [ -f "$install/done" ] && return 0
  rm -rf "$install"
  mkdir -p "$install/repo" || return 1
  git -C "$REPO" archive "$commit" | tar -x --no-same-owner -C "$install/repo" || return 1
  echo '[dev app] installing packages on Windows (once for each lock file)'
  win_node "$(wslpath -w "$install/repo/scripts/remote-checks/windows-copy.js")" install "$(wslpath -w "$install")" || return 1
  [ -f "$install/done" ]
}

# A windows copy's job: the work of devapp-job, done in Windows (see the Windows desktop copies note above).
devapp_windows_job() {
  local port="$1" commit="$2" data="$3" windir windir_w stamp install install_w started code gateway required actual relay_pid waited=0 data_w runtime_pid
  windows_setup || devapp_fail 'the Windows desktop could not be reached from this Linux space'
  windir="$WIN_BASE/apps/$port"
  windir_w="$WIN_BASE_W\\apps\\$port"
  echo "[dev app] unpacking this checkout on Windows ($(hostname))"
  rm -rf "$windir"
  mkdir -p "$windir/repo" "$WIN_BASE/installs" "$WIN_BASE/data" || devapp_fail 'could not make the Windows folders'
  git -C "$REPO" archive "$commit" | tar -x --no-same-owner -C "$windir/repo" || devapp_fail 'could not unpack the snapshot on Windows'
  cp "$windir/repo/scripts/remote-checks/windows-copy.js" "$windir/windows-copy.js" || devapp_fail 'the snapshot has no Windows copy helper'
  # Windows' Node is the one its PATH finds, and is not fetched: it has to be the version the project names.
  required="$(tr -d 'v \r\n' < "$windir/repo/.nvmrc" 2> /dev/null)"
  actual="$(win_node -v | tr -d 'v \r\n')"
  case "$actual" in "$required" | "$required".*) ;; *) devapp_fail "Windows has Node $actual, and this project needs $required" ;; esac

  stamp="$({ cat "$windir/repo/package-lock.json" "$windir/repo/package.json" "$windir/repo/.npmrc" 2> /dev/null; printf '%s' "$actual"; } | sha256 | cut -c1-16)"
  install="$WIN_BASE/installs/$stamp"
  install_w="$WIN_BASE_W\\installs\\$stamp"
  started="$(date +%s)"
  while [ ! -f "$install/done" ]; do
    with_lock "$DEVAPPS/win-install-$stamp.lock" bash "$SELF" devapp-win-install "$install" "$commit"
    code=$?
    [ "$code" -eq 0 ] && break
    [ "$code" -eq "$BUSY" ] || devapp_fail 'the package install on Windows failed'
    [ $(($(date +%s) - started)) -lt "$DEVAPP_INSTALL_WAIT_SECONDS" ] || devapp_fail 'another copy took too long to install packages'
    sleep 3
  done
  touch "$install/used"
  printf '%s\n' "$stamp" > "$DEVAPP_DIR/win-install"

  win_node "$windir_w\\windows-copy.js" build "$windir_w" "$install_w" || devapp_fail 'building the copy on Windows failed'

  # The address this Linux space reaches Windows by is an address of Windows' own, on the virtual network between them.
  gateway="$(ip route show default | awk '{print $3; exit}')"
  [ -n "$gateway" ] || devapp_fail 'this Linux space could not find its way to Windows'
  data_w="$WIN_BASE_W\\data\\$(devapp_win_data_name "$data")"
  echo "[dev app] starting Harness on the Windows desktop with its data in $data_w"
  win_node "$windir_w\\windows-copy.js" start "$windir_w" "$data_w" "$port" "$(cat "$DEVAPP_DIR/tree")" "$gateway" || devapp_fail 'Harness did not start on Windows'
  ensure_node "$(cat "$windir/repo/.nvmrc" 2> /dev/null)" || devapp_fail 'could not fetch the Node version'

  # Ready once Harness's window exists, which its debugging port lists as a page.
  until win_node "$windir_w\\windows-copy.js" ready "$port" "$windir_w" > "$DEVAPP_DIR/runtime.json" 2> /dev/null; do
    if [ "$waited" -ge 60 ] && [ -z "$(devapp_app_pids "$DEVAPP_DIR")" ]; then
      tail -n 40 "$windir/app.err"
      devapp_fail 'Harness stopped while starting on Windows'
    fi
    if [ "$waited" -ge "$DEVAPP_READY_SECONDS" ]; then
      tail -n 40 "$windir/app.err"
      echo "[dev app] last look at the debugging port: $(win_node "$windir_w\\windows-copy.js" ready "$port" "$windir_w" 2>&1 > /dev/null | tr -d '\r')"
      devapp_fail 'Harness did not open its debugging port on Windows'
    fi
    sleep 1
    waited=$((waited + 1))
  done
  # Only now: a listener on this port here is copied to Windows' loopback by WSL (its localhost forwarding), so one opened
  # before Harness had its debugging port took the port from Harness ("Cannot start http server for devtools").
  # The tunnel from the Mac ends at this port on loopback here; this joins it to the one Windows offers.
  node "$windir/repo/scripts/remote-checks/windows-copy.js" relay 127.0.0.1 "$port" "$gateway" "$port" >> "$DEVAPP_DIR/relay.log" 2>&1 &
  relay_pid=$!
  waited=0
  until curl -fsS "http://127.0.0.1:$port/json/version" > /dev/null 2>&1; do
    kill -0 "$relay_pid" 2> /dev/null || { tail -n 20 "$DEVAPP_DIR/relay.log"; devapp_fail 'the debugging port could not be joined to this Linux space'; }
    [ "$waited" -lt 20 ] || devapp_fail 'the debugging port on Windows could not be reached from this Linux space'
    sleep 1
    waited=$((waited + 1))
  done
  runtime_pid="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid))' "$DEVAPP_DIR/runtime.json")"
  devapp_app_pids "$DEVAPP_DIR" | grep -qx "$runtime_pid" || devapp_fail 'the runtime receipt does not name this owned process'
  echo ready > "$DEVAPP_DIR/state"
  echo "[dev app] ready on port $port (Windows desktop)"
  while [ -n "$(devapp_app_pids "$DEVAPP_DIR")" ]; do sleep 5; done
  echo '[dev app] Harness has exited'
}

# Prints the NAME=value lines that tell the copy which provider keys to act as if it holds (`dev-app.js start --fake-key`)
# and which Claude sign-in folders of this computer's Harness it may use (`--claude-sign-in`): names only, read by Harness's
# live-test context, so no key value or login exists in the copy. The records sit in the copy's own folder and go with it;
# only the exact words devapp-start accepts give a line, anything else none.
devapp_launch_env() {
  local keys sign_ins
  keys="$(cat "$1/fake-keys" 2>/dev/null)"
  case "$keys" in anthropic | openai | anthropic,openai) printf 'AIO_LIVETEST_FAKE_KEYS=%s\n' "$keys" ;; esac
  sign_ins="$(cat "$1/claude-sign-ins" 2>/dev/null)"
  ! devapp_sign_ins_ok "$sign_ins" || printf 'AIO_LIVETEST_CLAUDE_SIGN_INS=%s\n' "$sign_ins"
}

# One or two different folder names, comma-separated, of the form dev-app.js and Harness allow.
devapp_sign_ins_ok() {
  local LC_ALL=C name='[a-z0-9][a-z0-9-]{0,52}'
  local pattern="^$name(,$name)?\$"
  [[ $1 =~ $pattern ]] || return 1
  case "$1" in *,*) [ "${1%,*}" != "${1#*,}" ] ;; esac
}

# Where the Harness installed on this computer keeps its Claude sign-in folders. Only looked at here, never written.
devapp_sign_in_root() { printf '%s/Library/Application Support/harness/claude-cli-profiles' "$HOME"; }

# Whether <name> is a sign-in folder of this user's where it says it is: neither it nor either folder of Harness's above it
# is a link, which would lead somewhere else. Here a start is turned away before anything changes; the copy applies the
# same check when it starts a process with the folder, writes a new turn or reads the folder (live-test-context.ts), so one
# that goes during the build is listed but not used.
devapp_sign_in_folder() {
  local root
  root="$(devapp_sign_in_root)"
  [ ! -L "${root%/*}" ] && [ ! -L "$root" ] && [ -d "$root/$1" ] && [ ! -L "$root/$1" ] && [ -O "$root/$1" ]
}

# Whether every named sign-in folder is there.
devapp_sign_ins_present() {
  local name names
  IFS=, read -r -a names <<< "$1"
  for name in "${names[@]}"; do
    devapp_sign_in_folder "$name" || return 1
  done
}

# Whether every named sign-in folder is there; when one is not, prints the names there are and the `refused` result line.
devapp_sign_ins_refusal() {
  local names
  devapp_sign_ins_present "$1" && return 0
  names="$(devapp_sign_in_names)"
  echo "[dev app] the Claude sign-in folders this computer's Harness has: ${names:-(there are none)}"
  devapp_result refused 'this computer has no Claude sign-in folder of that name'
  return 1
}

# The sign-in folder names there are, space-separated, so a wrong name can be put right; nothing when there are none
# (`none` is itself a name a folder may have).
devapp_sign_in_names() {
  local dir name found=
  for dir in "$(devapp_sign_in_root)"/*; do
    name="${dir##*/}"
    devapp_sign_ins_ok "$name" && devapp_sign_in_folder "$name" && found="$found${found:+ }$name"
  done
  printf '%s' "$found"
}

# devapp-sign-ins <names>: whether this computer's Harness has every named Claude sign-in folder, and which it has. One
# result line; changes nothing. dev-app.js asks before it stops or replaces any copy.
cmd_devapp_sign_ins() {
  local present=false
  devapp_sign_ins_ok "${1:-}" || exit 4
  devapp_sign_ins_present "$1" && present=true
  printf '%s{"present":%s,"names":"%s"}\n' "$RESULT_PREFIX" "$present" "$(devapp_sign_in_names)"
}

# devapp-launch-env <port>: what devapp_launch_env gives the copy on that port.
cmd_devapp_launch_env() {
  devapp_port_ok "${1:-}" || exit 4
  devapp_launch_env "$(devapp_dir "$1")"
}

# Opens Harness for the copy, from inside devapp-job (it uses the job's locals: mode, bundle, work, data, port,
# renderer_port, executable).
devapp_open_app() {
  # Opened through the app launcher, not started from this shell: a program started over SSH can't read the login
  # keychain, where the AI tools keep their sign-ins. The app gets the logged-in session's environment plus these two.
  # Without the heap flag Harness would start itself again under another process id (src/main/main-process-bootstrap.ts).
  if [ "$mode" = packaged ]; then
  open -n -g -a "$bundle" \
    --stdout "$DEVAPP_DIR/app.out" --stderr "$DEVAPP_DIR/app.err" \
    --env AIO_LIVETEST=1 --env "AIO_LIVETEST_USER_DATA_PATH=$data" --env "AIO_LIVETEST_OWNER_FILE=$DEVAPP_DIR/livetest-owner.json" \
    --args --js-flags=--max-old-space-size=8192 "--remote-debugging-port=$port" ||
    devapp_fail 'the Mac would not open the packaged test copy'
  else
  local launch_env=() launch_pair
  while IFS= read -r launch_pair; do [ -n "$launch_pair" ] && launch_env+=("$launch_pair"); done < <(devapp_launch_env "$DEVAPP_DIR")
  if [ "$MAC" = 1 ]; then
  local open_env=()
  for launch_pair in ${launch_env[@]+"${launch_env[@]}"}; do open_env+=(--env "$launch_pair"); done
  open -n -g -a "$work/node_modules/electron/dist/Electron.app" \
    --stdout "$DEVAPP_DIR/app.out" --stderr "$DEVAPP_DIR/app.err" \
    --env "AIO_DEV_USER_DATA_PATH=$data" --env "PORT=$renderer_port" ${open_env[@]+"${open_env[@]}"} \
    --env AIO_LIVETEST=1 --env "AIO_LIVETEST_USER_DATA_PATH=$data" --env "AIO_LIVETEST_OWNER_FILE=$DEVAPP_DIR/livetest-owner.json" \
    --args --js-flags=--max-old-space-size=8192 "$work" "--remote-debugging-port=$port" ||
    devapp_fail 'the Mac would not open Harness'
  else
    # Linux has no keychain to reach, so Harness starts from this job, on a screen of its own in the job's group. The
    # screen is started apart from Harness rather than through xvfb-run, which would close it if Harness started itself
    # again (LT-731). A copy's packages have no setuid sandbox helper, so Chromium's sandbox is off, as in CI.
    # -fbdir puts the copy's folder on the screen's command line, so a clean-up after the job was killed outright finds it.
    # Only Linux's abstract socket: WSL mounts /tmp/.X11-unix for its own display, and nobody else can make sockets in it.
    Xvfb -displayfd 4 -screen 0 1920x1200x24 -nolisten tcp -nolisten unix -fbdir "$DEVAPP_DIR/" 4> "$DEVAPP_DIR/display" > "$DEVAPP_DIR/xvfb.log" 2>&1 &
    waited=0
    until [ -s "$DEVAPP_DIR/display" ]; do
      [ "$waited" -lt 30 ] || devapp_fail 'the screen for Harness did not start'
      sleep 1
      waited=$((waited + 1))
    done
    env ${launch_env[@]+"${launch_env[@]}"} DISPLAY=":$(tr -dc 0-9 < "$DEVAPP_DIR/display")" AIO_DEV_USER_DATA_PATH="$data" PORT="$renderer_port" AIO_LIVETEST=1 \
      AIO_LIVETEST_USER_DATA_PATH="$data" AIO_LIVETEST_OWNER_FILE="$DEVAPP_DIR/livetest-owner.json" \
      "$executable" --js-flags=--max-old-space-size=8192 "$work" "--remote-debugging-port=$port" --no-sandbox \
      < /dev/null > "$DEVAPP_DIR/app.out" 2> "$DEVAPP_DIR/app.err" &
  fi
  fi
}

# Waits, inside devapp-job, until the opened Harness is ready and its runtime receipt names one of the copy's processes.
devapp_wait_ready() {
  waited=0
  # Ready once Harness's window exists, which its debugging port lists as a page; the port itself answers sooner.
  until { curl -fsS "http://127.0.0.1:$port/json/list" 2> /dev/null | grep -q '"type": *"page"'; } &&
    node scripts/remote-checks/live-test-copy.js ready "$DEVAPP_DIR" > /dev/null; do
    if [ "$waited" -ge 60 ] && [ -z "$(devapp_app_pids "$DEVAPP_DIR")" ]; then
      tail -n 40 "$DEVAPP_DIR/app.err"
      devapp_fail 'Harness stopped while starting'
    fi
    [ "$waited" -lt "$DEVAPP_READY_SECONDS" ] || { tail -n 40 "$DEVAPP_DIR/app.err"; devapp_fail 'Harness did not open its debugging port'; }
    sleep 1
    waited=$((waited + 1))
  done
  [ -n "$(devapp_app_pids "$DEVAPP_DIR")" ] || devapp_fail 'Harness stopped while starting'
  local runtime_pid
  runtime_pid="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid))' "$DEVAPP_DIR/runtime.json")"
  devapp_app_pids "$DEVAPP_DIR" | grep -qx "$runtime_pid" || devapp_fail 'the runtime receipt does not name this owned process'
}

# devapp-job <port>: the copy itself, leading its own process group.
cmd_devapp_job() {
  local port="$1" data commit work stamp install started code renderer_port mode bundle executable sign_ins waited=0 codex_pin
  DEVAPP_DIR="$(devapp_dir "$port")"
  data="$(cat "$DEVAPP_DIR/data")"
  commit="$(cat "$DEVAPP_DIR/commit")"
  mode="$(cat "$DEVAPP_DIR/mode")"
  trap devapp_job_end EXIT
  # A stop or the time limit signals the group; leaving through `exit` runs the clean-up above.
  trap 'exit 0' TERM
  # The time limit acts only while this job is still the copy's: if the job was killed outright, the group's id may by
  # then be someone else's.
  local began
  began="$(cat "$DEVAPP_DIR/started" 2>/dev/null)"
  began="${began:-$(date +%s)}"
  # The limit is read again at each look, so an extension of this copy (and only this copy: the record is in its own folder)
  # takes effect without restarting anything. A job begun by an older script slept the standard time in one go and would
  # ignore the record, so only a job that leaves this marker can be extended.
  : > "$DEVAPP_DIR/extendable"
  ( while [ "$(date +%s)" -lt $(($began + $(devapp_lifetime "$DEVAPP_DIR"))) ]; do sleep "$DEVAPP_TIMER_POLL_SECONDS"; done
    # A job killed outright leaves Harness and the screens' server running; they still go, if the folder is still this
    # copy's. The folder itself goes at the next start. (This shell carries the job's name, so it can't use
    # devapp_stop_dir, which would stop it part-way.)
    if ! devapp_alive "$DEVAPP_DIR"; then
      if [ "$(cat "$DEVAPP_DIR/started" 2>/dev/null)" = "$began" ]; then
        devapp_stop_app "$DEVAPP_DIR"
        devapp_stop_codex_pin "$DEVAPP_DIR"
        for member in $(pgrep -g "$$" 2>/dev/null); do
          ps -ww -p "$member" -o command= 2>/dev/null | grep -qF -- "$DEVAPP_DIR/" && kill -KILL "$member" 2>/dev/null
        done
      fi
      exit 0
    fi
    echo '[dev app] stopping: the time limit was reached'
    kill -TERM -- "-$$" ) &

  if [ "$mode" = windows ]; then devapp_windows_job "$port" "$commit" "$data"; return; fi
  echo "[dev app] checking out on $(hostname)"
  work="$DEVAPP_DIR/repo"
  mkdir -p "$work" && cd "$work" || devapp_fail 'could not make the checkout folder'
  git init -q || devapp_fail 'could not make the checkout'
  git fetch -q "$REPO" "refs/snapshots/$commit" || devapp_fail 'could not read the snapshot'
  git checkout -q --force --detach FETCH_HEAD || devapp_fail 'could not check out the snapshot'
  ensure_node "$(cat .nvmrc 2>/dev/null)" || devapp_fail 'could not fetch the Node version'

  if [ "$(cat "$DEVAPP_DIR/unlock-signing")" = 1 ]; then
    [ "$mode" = packaged ] || devapp_fail 'signing unlock is only available for an owned packaged build'
    /usr/bin/xcrun swiftc scripts/remote-checks/unlock-signing-keychain.swift -o "$DEVAPP_DIR/unlock-signing-keychain" \
      < /dev/null > "$DEVAPP_DIR/unlock-build.log" 2>&1 || devapp_fail 'could not build the noninteractive signing helper'
    # The parent and this job share one SSH security session. No ACL/partition/trust change or key export occurs.
    perl -e 'alarm 15; exec @ARGV or exit 127' "$DEVAPP_DIR/unlock-signing-keychain" || devapp_fail 'noninteractive signing keychain unlock failed'
  fi

  stamp="$(install_stamp | sha256 | cut -c1-16)"
  install="$DEVAPPS/installs/$stamp"
  started="$(date +%s)"
  while [ ! -f "$install/done" ]; do
    with_lock "$install.lock" bash "$SELF" devapp-install "$install" "$commit"
    code=$?
    [ "$code" -eq 0 ] && break
    [ "$code" -eq "$BUSY" ] || devapp_fail 'the package install failed'
    [ $(($(date +%s) - started)) -lt "$DEVAPP_INSTALL_WAIT_SECONDS" ] || devapp_fail 'another copy took too long to install packages'
    sleep 3
  done
  touch "$install/used"
  ln -sfn "$install/repo/node_modules" node_modules || devapp_fail 'could not link the packages'

  # A Codex pin (`dev-app.js start --codex-pin`): that exact version goes into this copy's own folder and first on PATH for the
  # builds, so build:main's protocol refresh (scripts/refresh-codex-protocol.js) asks it, not whatever Codex this computer has.
  # The running copy finds it through its own profile (placed after the profile is owned, below); nothing outside the copy's
  # folder is touched, and no Codex install, home or sign-in of this computer is read or changed.
  codex_pin="$(cat "$DEVAPP_DIR/codex-pin-version" 2>/dev/null || echo none)"
  local plain_path="$PATH"
  if [ "$codex_pin" != none ]; then
    [ "$mode" = dev ] || devapp_fail 'a Codex pin is for a development copy only'
    [ -f scripts/remote-checks/codex-pin.js ] || devapp_fail 'this checkout has no scripts/remote-checks/codex-pin.js, so it cannot pin Codex'
    echo "[dev app] installing Codex $codex_pin for this copy only"
    node scripts/remote-checks/codex-pin.js install "$codex_pin" "$DEVAPP_DIR/codex-pin" || devapp_fail "Codex $codex_pin could not be installed for this copy"
    PATH="$DEVAPP_DIR/codex-pin/bin:$PATH"
    export PATH
  fi

  if [ "$mode" = packaged ]; then
    echo '[dev app] building a signed directory package; no install or publication'
    node scripts/remote-checks/live-test-copy.js package "$DEVAPP_DIR" > "$DEVAPP_DIR/package.log" 2>&1 ||
      { tail -n 40 "$DEVAPP_DIR/package.log"; devapp_fail 'the signed live-test package did not build'; }
    bundle="$(cat "$DEVAPP_DIR/bundle")"
    executable="$bundle/Contents/MacOS/Harness"
  else
  echo '[dev app] building the main process'
  npm run build:main > "$DEVAPP_DIR/build.log" 2>&1 || { tail -n 40 "$DEVAPP_DIR/build.log"; devapp_fail 'npm run build:main failed'; }
  # After build:main, which clears dist/. Without this binary the copy's sessions get no orchestrator tools (LT-1103).
  echo '[dev app] building the orchestrator tools helper'
  npm run build:aio-mcp-dist > "$DEVAPP_DIR/aio-mcp.log" 2>&1 ||
    { tail -n 40 "$DEVAPP_DIR/aio-mcp.log"; devapp_fail 'npm run build:aio-mcp-dist failed'; }
  if [ "$codex_pin" != none ]; then
    # Both the pinned command and the protocol compiled into the copy must be the pin; the start fails otherwise.
    node scripts/remote-checks/codex-pin.js readback "$DEVAPP_DIR/codex-pin" "$work" > "$DEVAPP_DIR/codex-pin.out" 2>&1
    code=$?
    cat "$DEVAPP_DIR/codex-pin.out"
    [ "$code" -eq 0 ] || devapp_fail "the pinned Codex $codex_pin does not match the protocol this copy was built with"
    sed -n 's/^AIO_CODEX_PIN_READBACK //p' "$DEVAPP_DIR/codex-pin.out" > "$DEVAPP_DIR/codex-pin.json"
    [ -s "$DEVAPP_DIR/codex-pin.json" ] || devapp_fail 'the Codex pin read-back was empty'
    # The builds are done: the copy itself gets the usual PATH and asks its own profile for the pin, for Codex alone.
    PATH="$plain_path"
  fi
  echo '[dev app] building the screens'
  NG_CLI_ANALYTICS=false node node_modules/@angular/cli/bin/ng.js build --configuration development \
    --output-path "$DEVAPP_DIR/renderer" > "$DEVAPP_DIR/renderer.log" 2>&1 ||
    { tail -n 40 "$DEVAPP_DIR/renderer.log"; devapp_fail 'the screens did not build'; }

  bash "$SELF" devapp-serve "$DEVAPP_DIR/renderer/browser" "$DEVAPP_DIR/renderer-port" > "$DEVAPP_DIR/serve.log" 2>&1 &
  while [ ! -s "$DEVAPP_DIR/renderer-port" ]; do
    [ "$waited" -lt 30 ] || devapp_fail 'the screens server did not start'
    sleep 1
    waited=$((waited + 1))
  done
  renderer_port="$(cat "$DEVAPP_DIR/renderer-port")"
  if [ "$MAC" = 1 ]; then executable="$work/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"; else executable="$work/node_modules/electron/dist/electron"; fi
  fi

  node scripts/remote-checks/live-test-copy.js prepare "$DEVAPP_DIR" "$data" "$executable" "$mode" "$(cat "$DEVAPP_DIR/tree")" "$port" "$codex_pin" ||
    devapp_fail 'the live-test profile or executable could not be owned safely'
  # After prepare, which empties the profile's overrides folder.
  if [ "$codex_pin" != none ]; then
    node scripts/remote-checks/codex-pin.js place "$DEVAPP_DIR/codex-pin" "$data" || devapp_fail 'the pinned Codex could not be placed in the copy profile'
  fi

  if curl -fsS "http://127.0.0.1:$port/json/version" > /dev/null 2>&1; then
    devapp_fail 'something else already answers on that debugging port here'
  fi
  echo "[dev app] starting Harness with its data in $data"
  devapp_open_app
  devapp_wait_ready
  # A sign-in folder that went during the build doesn't stop the copy (live-test-context.ts), so it is said here.
  sign_ins="$(cat "$DEVAPP_DIR/claude-sign-ins" 2>/dev/null)"
  if [ -n "$sign_ins" ] && ! devapp_sign_ins_present "$sign_ins"; then
    echo "[dev app] a Claude sign-in folder it was started with ($sign_ins) is no longer here; the copy lists that account but cannot use it"
  fi
  echo ready > "$DEVAPP_DIR/state"
  echo "[dev app] ready on port $port"
  # `reopen` (a Mac copy) asks for one more opening the next time Harness quits, for a check that quits and reopens
  # it; without it the copy ends when Harness does. The old runtime receipt goes first, so ready means the new one.
  while :; do
    while [ -n "$(devapp_app_pids "$DEVAPP_DIR")" ]; do sleep 5; done
    [ "$MAC" = 1 ] && [ -f "$DEVAPP_DIR/reopen" ] || break
    # Harness may be starting itself again (a permission repair, a safe restart): only a quit that stays a quit reopens.
    sleep 3
    [ -z "$(devapp_app_pids "$DEVAPP_DIR")" ] || continue
    rm -f "$DEVAPP_DIR/reopen" "$DEVAPP_DIR/runtime.json"
    echo '[dev app] Harness has quit; opening it again as asked'
    devapp_open_app
    devapp_wait_ready
    echo "[dev app] ready again on port $port"
  done
  echo '[dev app] Harness has exited'
}

# The screens' server for a copy, in place of `ng serve`: serves the built screens, sending index.html for any path that
# names no file, as the screens' own routes expect. It listens on a free port on 127.0.0.1 and writes the port to the
# file given. It lives here, not in the snapshot, so a worktree made before it existed still gets it.
DEVAPP_SERVE_JS='
const fs = require("fs");
const http = require("http");
const path = require("path");
const [root, portFile] = process.argv.slice(1).map(given => path.resolve(given));
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".wasm": "application/wasm",
};
function fileFor(url) {
  let name;
  try { name = decodeURIComponent(new URL(url, "http://localhost").pathname); } catch { return path.join(root, "index.html"); }
  const file = path.resolve(root, "." + name);
  const found = file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
  return found ? file : path.join(root, "index.html");
}
const server = http.createServer((request, response) => {
  const file = fileFor(request.url || "/");
  fs.readFile(file, (err, body) => {
    if (err) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "content-type": types[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" });
    response.end(body);
  });
});
server.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(portFile + ".tmp", server.address().port + "\n");
  fs.renameSync(portFile + ".tmp", portFile);
});
'

# devapp-serve <folder> <port file>
cmd_devapp_serve() {
  exec node -e "$DEVAPP_SERVE_JS" "$1" "$2"
}

# Whether the copy in $1 is still the one a tunnel was opened for (a queue copy by its owner $2, any other by its job id $3),
# alive and ready.
devapp_held_copy() {
  if [ -n "$2" ]; then devapp_owned_by "$1" "$2"; else devapp_same_job "$1" "$3"; fi &&
    devapp_alive "$1" && [ "$(devapp_state "$1")" = ready ]
}

# The far ends (devapp-hold) still running for port $1, one process id a line. Each records itself as holds/<port>.<pid>; a
# record whose process is no longer a hold of that port is left over and goes.
devapp_hold_pids() {
  local mark pid
  for mark in "$DEVAPPS/holds/$1".*; do
    [ -e "$mark" ] || continue
    pid="${mark##*.}"
    if ps -ww -p "$pid" -o command= 2>/dev/null | grep -qE -- "devapp-hold $1 "; then echo "$pid"; else rm -f "$mark"; fi
  done
}

# Ends every tunnel's far end still running for port $1 and waits for each to go, so a copy launched after this is never
# reached through a tunnel opened for the copy before it. Each was for a copy that has gone, so it would end by itself at its
# next look; this does not wait for that look. One that will not go is killed, with its pause.
devapp_end_holds() {
  local pids pid waited=0
  pids="$(devapp_hold_pids "$1")"
  [ -n "$pids" ] || return 0
  kill -TERM $pids 2>/dev/null
  while [ -n "$(devapp_hold_pids "$1")" ] && [ "$waited" -lt 50 ]; do sleep 0.2; waited=$((waited + 1)); done
  for pid in $(devapp_hold_pids "$1"); do
    pkill -KILL -P "$pid" 2>/dev/null
    kill -KILL "$pid" 2>/dev/null
    rm -f "$DEVAPPS/holds/$1.$pid"
  done
}

# The id the browser answering on port $1 here gives itself, at the end of its /json/version webSocketDebuggerUrl (new each
# time it starts; dev-app.js BROWSER_ID), or nothing.
devapp_browser_id() {
  curl -fsS -m 5 "http://127.0.0.1:$1/json/version" 2>/dev/null | tr -d '\r\n' |
    sed -n 's|.*"webSocketDebuggerUrl" *: *"ws://[^"]*/devtools/browser/\([0-9A-Za-z-]\{8,64\}\)".*|\1|p'
}

# devapp-hold <port> <owner|job>: the far end of the Mac's tunnel to the copy a start made or joined, named as devapp-stop
# names it. Says `held <browser id>` once, naming the browser that copy's debugging port answers for, so the Mac can tell
# that copy from anything else answering on its own end of the tunnel. Then it lasts as long as that copy, so the tunnel
# closes when it stops for any reason. It is never the way to a copy that replaced that one: a start ends every far end
# for the port (devapp_end_holds) after giving the port its new job id and before launching the new copy. This records
# itself before its first look at the id, so either that start finds it and ends it, or this look already sees the new id
# and refuses. The browser id is read between two looks, so a match on the second says it was this copy's. The record and
# the pause are not local, as the exit trap runs after the function has returned.
cmd_devapp_hold() {
  local dir owner= job= browser
  devapp_port_ok "${1:-}" || exit 4
  dir="$(devapp_dir "$1")"
  if devapp_queue_owner_ok "${2:-}"; then owner="$2"
  elif devapp_job_id_ok "${2:-}"; then job="$2"
  else exit 4; fi
  mkdir -p "$DEVAPPS/holds" || exit 1
  DEVAPP_HOLD_MARK="$DEVAPPS/holds/$1.$$"
  DEVAPP_HOLD_NAP=
  # The pause goes too, or it would keep the connection open after this has gone.
  trap '[ -z "$DEVAPP_HOLD_NAP" ] || kill "$DEVAPP_HOLD_NAP" 2>/dev/null; rm -f "$DEVAPP_HOLD_MARK"' EXIT
  trap 'exit 0' TERM
  : > "$DEVAPP_HOLD_MARK"
  devapp_held_copy "$dir" "$owner" "$job" || { echo "the copy on port $1 is not the ready copy this tunnel was for"; exit 4; }
  browser="$(devapp_browser_id "$1")"
  [ -n "$browser" ] || { echo "the copy on port $1 did not name its browser on its debugging port"; exit 4; }
  devapp_held_copy "$dir" "$owner" "$job" || { echo "the copy on port $1 is not the ready copy this tunnel was for"; exit 4; }
  echo "held $browser"
  while devapp_held_copy "$dir" "$owner" "$job"; do
    sleep 5 &
    DEVAPP_HOLD_NAP=$!
    wait "$DEVAPP_HOLD_NAP"
    DEVAPP_HOLD_NAP=
  done
}

# devapp-probe <port>: says whether the copy's debugging port answers on this computer's loopback, which is where the tunnel's
# far end reaches it (on a Windows desktop copy, through the relay). dev-app.js asks when its tunnel does not work, to say
# whether the copy or the connection to it is at fault. The reasons are fixed phrases.
cmd_devapp_probe() {
  devapp_port_ok "${1:-}" || exit 4
  if curl -fsS -m 5 "http://127.0.0.1:$1/json/version" > /dev/null 2>&1; then
    devapp_result answers ''
  else
    devapp_result silent 'nothing answers on its debugging port there'
  fi
}

# devapp-shell <port>, with a script on stdin: runs it in the copy's checkout with the copy's data folder named in
# AIO_DEV_USER_DATA_PATH, for reading its logs and database.
cmd_devapp_shell() {
  local dir
  devapp_port_ok "$1" || exit 4
  dir="$(devapp_dir "$1")"
  export AIO_DEV_USER_DATA_PATH
  if [ "$(cat "$dir/mode" 2>/dev/null || echo dev)" = windows ]; then
    # The copy's files are on Windows' disk, read from here; this Linux space's tools see them, Windows' own do not.
    windows_setup && [ -d "$WIN_BASE/apps/$1/repo" ] || { echo "remote-run.sh: there is no Harness copy on port $1 here" >&2; exit 3; }
    cd "$WIN_BASE/apps/$1/repo" || exit 1
    AIO_DEV_USER_DATA_PATH="$WIN_BASE/data/$(devapp_win_data_name "$(cat "$dir/data")")"
  else
    [ -d "$dir/repo" ] || { echo "remote-run.sh: there is no Harness copy on port $1 here" >&2; exit 3; }
    cd "$dir/repo" || exit 1
    AIO_DEV_USER_DATA_PATH="$(cat "$dir/data")"
  fi
  ensure_node "$(cat .nvmrc 2>/dev/null)" || true
  # Nothing over SSH stops a command whose connection has gone (a `tail -f`, say), so it runs in a group of its own
  # for at most the time the Mac waits for it. Bash gives a background job /dev/null as stdin, hence the copy on 3.
  local script_pid watchdog code
  exec 3<&0
  perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' bash -s <&3 &
  script_pid=$!
  exec 3<&-
  ( trap 'kill "$timer" 2>/dev/null; exit 0' TERM; sleep "$DEVAPP_SHELL_SECONDS" & timer=$!; wait "$timer"
    kill -TERM -- "-$script_pid" 2>/dev/null; sleep 5; kill -KILL -- "-$script_pid" 2>/dev/null ) &
  watchdog=$!
  wait "$script_pid"
  code=$?
  kill "$watchdog" 2>/dev/null
  # Anything the script left running in the background (a `tail -f &`) would hold the connection open.
  kill -KILL -- "-$script_pid" 2>/dev/null
  return "$code"
}

# devapp-extend <port> <hours>: keeps the live copy on that port until <hours> (1 to 168) from now, as long as that is no more
# than DEVAPP_MAX_LIFETIME_SECONDS after the copy started; a longer ask is refused and changes nothing. It never shortens a
# copy's time. It writes one record in that port's own folder, so no other copy is touched. The reasons are fixed phrases.
cmd_devapp_extend() {
  local port="${1:-}" hours="${2:-}" dir started lifetime
  devapp_port_ok "$port" || exit 4
  case "$hours" in '' | *[!0-9]* | 0*) exit 4 ;; esac
  [ "${#hours}" -le 3 ] && [ "$hours" -le 168 ] || exit 4
  dir="$(devapp_dir "$port")"
  devapp_lock || { devapp_result busy 'another start here is taking too long'; return 0; }
  if ! devapp_alive "$dir"; then
    devapp_unlock
    devapp_result none 'no live copy is on that port'
    return 0
  fi
  if [ ! -f "$dir/extendable" ]; then
    devapp_unlock
    devapp_result refused 'this copy was started before its time could be extended; stop it and start it again'
    return 0
  fi
  started="$(cat "$dir/started" 2>/dev/null)"
  case "$started" in '' | *[!0-9]*) devapp_unlock; devapp_result failed 'the copy has no start time on record'; return 0 ;; esac
  lifetime=$(($(date +%s) - started + hours * 3600))
  if [ "$lifetime" -gt "$DEVAPP_MAX_LIFETIME_SECONDS" ]; then
    devapp_unlock
    devapp_result refused 'a copy can run for 7 days at most after it started'
    return 0
  fi
  if [ "$lifetime" -gt "$(devapp_lifetime "$dir")" ]; then
    if ! { printf '%s\n' "$lifetime" > "$dir/lifetime.tmp" && mv -f "$dir/lifetime.tmp" "$dir/lifetime"; }; then
      rm -f "$dir/lifetime.tmp"
      devapp_unlock
      devapp_result failed 'the new time could not be saved, so the copy keeps its old time'
      return 0
    fi
  fi
  devapp_unlock
  echo "[dev app] the copy on port $port stops by itself at $(devapp_ends_at "$dir") unless stopped sooner"
  devapp_result extended ''
}

# devapp-reopen <port>: the live Mac copy on that port opens Harness again, once, the next time Harness quits (see the
# end of devapp-job), instead of ending with it. The reasons are fixed phrases.
cmd_devapp_reopen() {
  local port="${1:-}" dir
  devapp_port_ok "$port" || exit 4
  dir="$(devapp_dir "$port")"
  if ! devapp_alive "$dir" || [ "$(devapp_state "$dir")" != ready ]; then
    devapp_result none 'no live copy is on that port'
    return 0
  fi
  if [ "$MAC" != 1 ]; then
    devapp_result refused 'only a copy on a Mac can be opened again'
    return 0
  fi
  : > "$dir/reopen" || { devapp_result failed 'the request could not be saved'; return 0; }
  echo "[dev app] the copy on port $port opens Harness again the next time it quits"
  devapp_result armed ''
}

# devapp-stop <port> <owner|job>: with a queue owner (36 characters, see devapp_queue_owner_ok) only that queue copy; with a job
# id (32 hex digits, from a start's result line) only while the copy on that port is still that job's. One of them is
# required: a port alone names whatever copy is there now, which may be a newer one than the caller means. Either is checked
# and stopped under the start lock, so a stale stop never stops a newer copy that replaced the one it was for. A queue copy is
# never stopped without its owner. Every answer ends in one result line; for a copy that isn't a queue's, its status is
# `stopped`, `left` (another job's copy is on the port now, and was left alone) or `none` (nothing of that job is left), so
# the caller knows whether the record it keeps for that copy may go.
cmd_devapp_stop() {
  local owner= job= dir
  devapp_port_ok "${1:-}" || exit 4
  [ $# -eq 2 ] || exit 4
  dir="$(devapp_dir "$1")"
  if devapp_queue_owner_ok "$2"; then owner="$2"
  elif devapp_job_id_ok "$2"; then job="$2"
  else exit 4; fi
  # The identity check and stop share the lock with starts, including when the port has since been reused.
  devapp_lock || { echo "the copy on port $1 could not be stopped: another start here is taking too long"; exit 1; }
  if [ -n "$owner" ]; then
    # An interrupted start may still be waiting for this lock. Do not let it launch after cleanup.
    touch "$DEVAPPS/cancel-$owner" || { devapp_unlock; exit 1; }
    if [ -e "$dir" ] && ! devapp_owned_by "$dir" "$owner"; then
      devapp_unlock
      devapp_result refused 'that port belongs to a different copy'
      return 0
    fi
  elif [ -f "$dir/queue-owner" ]; then
    devapp_unlock
    echo 'this queue copy needs its own stop command' >&2
    exit 1
  elif ! devapp_same_job "$dir" "$job"; then
    devapp_unlock
    # Every copy made since job ids exist has one, so a port with none has nothing of that job left (or no copy at all).
    if [ -s "$dir/job" ]; then
      echo "left the copy on port $1 alone: it is not the one this stop was for"
      devapp_result left 'another copy is on that port now'
    else
      echo "no copy of that job is left on port $1"
      devapp_result none ''
    fi
    return 0
  fi
  devapp_stop_dir "$dir"
  if [ -n "$owner" ]; then
    if [ -e "$dir" ]; then devapp_result failed 'the queue copy could not be removed'
    else devapp_result stopped ''; fi
  else
    echo "stopped the Harness copy on port $1"
    devapp_result stopped ''
  fi
  devapp_unlock
}

# devapp-sr <start|focus|log|stop> <port> [lines seen]: the Windows screen reader of the copy on <port>, which only a Windows desktop copy
# has. It is screen-reader.js, run in Windows through windows-copy.js: a pinned, checksum-verified portable NVDA kept inside the
# copy's own folder, started with a speech log, read back as text and deleted on stop (and when the copy stops). One result line.
cmd_devapp_sr() {
  local action="${1:-}" dir
  devapp_port_ok "${2:-}" || exit 4
  case "$action" in start | focus | log | stop) ;; *) exit 4 ;; esac
  case "${3:-0}" in '' | *[!0-9]*) exit 4 ;; esac
  dir="$(devapp_dir "$2")"
  if [ "$(cat "$dir/mode" 2>/dev/null || echo dev)" != windows ]; then
    if [ "$action" = stop ]; then devapp_result none "there is no Windows desktop copy on port $2 here, so no screen reader to stop"
    else devapp_result refused "the copy on port $2 is not a Windows desktop copy (start it with --windows), so it has no screen reader"; fi
    return 0
  fi
  devapp_win "$dir" "sr-$action" "${3:-0}" | tr -d '\r'
}

# devapp-load <port>: one result line with the 5-minute load average, the processors, the live copies and, when the
# copy on that port is one of them, its files' tree, data folder, mode and job id, so dev-app.js can pass a busy machine by and
# go back to the one with its copy. `kept` says that port's folder is still here, live or not, so `shell` can read a
# stopped copy's logs, and `job` is that folder's job id, live or not, so a stop of what is left there names it and never
# the port alone (a stopped copy from before ids existed has none, and is left for the next start's tidying). Every value is a number or a fixed-form name, so none needs escaping.
cmd_devapp_load() {
  local load cores dir copies=0 copy=null kept=false job=
  devapp_port_ok "${1:-}" || exit 4
  dir="$(devapp_dir "$1")"
  [ -d "$dir" ] && kept=true
  # The job id is what a later stop of this copy names (devapp-stop <port> <job>). It is read before and after the rest:
  # a copy replaced in between has another id (a replacement removes the folder first), and then none is reported, so
  # nothing read here can be used to stop the replacement. Only a live copy made before ids existed is given one: a file
  # made in a stopped copy's folder, outside the start lock, could land while that folder is being removed and keep it.
  if devapp_alive "$dir"; then job="$(devapp_job_of "$dir")"; else job="$(cat "$dir/job" 2>/dev/null)"; fi
  if devapp_alive "$dir"; then
    copy="$(printf '{"tree":"%s","data":"%s","mode":"%s","fakeKeys":"%s","codexPin":"%s","claudeSignIns":"%s"' "$(cat "$dir/tree" 2>/dev/null)" "$(cat "$dir/data" 2>/dev/null)" "$(cat "$dir/mode" 2>/dev/null || echo dev)" "$(cat "$dir/fake-keys" 2>/dev/null || echo none)" "$(cat "$dir/codex-pin-version" 2>/dev/null || echo none)" "$(cat "$dir/claude-sign-ins" 2>/dev/null)")"
  fi
  devapp_job_id_ok "$job" && [ "$(cat "$dir/job" 2>/dev/null)" = "$job" ] || job=
  [ "$copy" = null ] || copy="$copy,\"job\":\"$job\"}"
  if [ "$MAC" = 1 ]; then
    # C locale: in some others the decimal point is a comma, which is not JSON.
    load="$(LC_ALL=C sysctl -n vm.loadavg | awk '{print $3}')"
    cores="$(sysctl -n hw.ncpu)"
  else
    load="$(awk '{print $2}' /proc/loadavg)"
    cores="$(nproc)"
  fi
  for dir in "$DEVAPPS"/apps/*; do
    [ -d "$dir" ] && devapp_alive "$dir" && copies=$((copies + 1))
  done
  printf '%s{"load":%s,"cores":%s,"copies":%s,"limit":%s,"copy":%s,"kept":%s,"job":"%s"}\n' "$RESULT_PREFIX" "$load" "$cores" "$copies" "$DEVAPP_LIMIT" "$copy" "$kept" "$job"
}

# devapp-providers: one result line naming which AI tools are installed here, so `dev-app.js start --needs` can pick a
# computer before building anything. The names are this fixed list (never input). They are looked for on the account's
# login-shell PATH, which is what the copy's own tool detection reads, plus the folders tools usually install into that a
# profile may only add for interactive shells. Installed only: whether one is signed in is the copy's own business (a Mac
# login keychain can't be read over SSH).
DEVAPP_PROVIDERS='claude codex copilot agy opencode cursor-agent grok'
cmd_devapp_providers() {
  local login_shell="${SHELL:-/bin/sh}" extra="" dir found name listed="" probe
  [ -x "$login_shell" ] || login_shell=/bin/sh
  for dir in "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.npm-global/bin" "$HOME/.bun/bin" "$HOME/.volta/bin" "$HOME"/.nvm/versions/node/*/bin; do
    # The folder is written into the script below, so one with a quote, a dollar sign or a space is left out.
    case "$dir" in *[!A-Za-z0-9._/-]*) continue ;; esac
    [ -d "$dir" ] && extra="$extra:$dir"
  done
  # The login shell hands its PATH to a plain sh, which does the looking, so no shell's own syntax matters.
  probe='PATH="$PATH'"$extra"'"; for name in '"$DEVAPP_PROVIDERS"'; do command -v "$name" > /dev/null 2>&1 && echo "provider:$name"; done'
  found="$("$login_shell" -l -c 'exec /bin/sh -c "$0"' "$probe" < /dev/null 2> /dev/null)"
  for name in $DEVAPP_PROVIDERS; do
    printf '%s\n' "$found" | grep -qx "provider:$name" && listed="$listed${listed:+,}\"$name\""
  done
  printf '%s{"installed":[%s]}\n' "$RESULT_PREFIX" "$listed"
}

cmd_devapp_status() {
  local dir port worker found=0 marker started at
  for dir in "$DEVAPPS"/apps/*; do
    [ -d "$dir" ] || continue
    found=1
    port="${dir##*/}"
    if devapp_alive "$dir"; then
      worker=
      [ -f "$dir/winworker" ] && worker=', with a disposable Windows worker'
      echo "port $port: $(devapp_state "$dir"), data in $(cat "$dir/data" 2>/dev/null), stops by itself at $(devapp_ends_at "$dir")$worker"
    else
      echo "port $port: $(devapp_state "$dir") ($(cat "$dir/reason" 2>/dev/null || echo 'not running'))"
    fi
  done
  [ "$found" = 1 ] || echo 'no Harness copies here'
  for marker in "$DEVAPPS"/winworker-*.remote; do
    [ -f "$marker" ] || continue
    port="${marker##*/winworker-}"
    started="$(awk 'NR == 1 { print $1 }' "$marker" 2>/dev/null)"
    case "$started" in '' | *[!0-9]*) continue ;; esac
    at=$((10#$started + DEVAPP_LIFETIME_SECONDS))
    if [ "$MAC" = 1 ]; then at="$(date -r "$at" +%H:%M)"; else at="$(date -d "@$at" +%H:%M)"; fi
    if [ "$(awk 'NR == 1 { print $2 }' "$marker" 2>/dev/null)" = copy-stopped ]; then
      echo "a disposable Windows worker here for the copy on port ${port%.remote}, which has stopped, could not be confirmed removed: the next start here tries again"
    else
      echo "a disposable Windows worker here for the copy on port ${port%.remote} on another computer, stops by itself at $at"
    fi
  done
}

# ---- A disposable Windows worker for a copy (dev-app.js worker-start) --------------------------------------------------
# The PC's Linux space can start Windows programs as the Windows user, by their full path (its PATH leaves them out). A
# check of the Windows paths a worker uses (LT-SC-7) needs a worker that is really Windows, joined to a copy's own
# coordinator and thrown away afterwards; this makes one. The worker is a copy of the installed worker's files under a
# folder of its own in Windows's temp folder, with its own home (the .aio-worker-home marker), config and logs, a fresh
# node id and one workspace folder. Nothing of the installed worker is changed: its native modules are copied, not
# shared, so a copy that has them loaded can never block its updates. It lives and dies with the copy it was made for.
# AIO_WINDOWS_MOUNT is where WSL mounts Windows's drives; only the tests set it, to a folder standing in for them.
WINDOWS_MOUNT="${AIO_WINDOWS_MOUNT:-/mnt}"
WINDOWS_POWERSHELL="$WINDOWS_MOUNT/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
WINWORKER_PRODUCTION_COORDINATOR_PORT=4878
# The longest a worker start may run here before it is cut off and removed; the Mac side waits longer (WORKER_LIMIT_MS).
WINWORKER_START_SECONDS="${AIO_WINWORKER_START_SECONDS:-240}"

# The Windows side's script, sent whole to PowerShell as a file in Windows's temp folder. It sits in a single-quoted
# string here, so it can hold no single quote.
WINWORKER_PS='
param([string]$Action, [int]$Port, [int]$CoordinatorPort, [string]$LinuxAddress = "none", [string]$CoordinatorHost = "none", [string]$Bundle = "", [string]$Extension = "", [string]$ExtensionHash = "", [string]$NodeId = "")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Join-Path ([IO.Path]::GetTempPath()) "aio-lt-winworker-$Port"
$prefix = "AIO_WINWORKER_RESULT "
function Say($result) { Write-Output ($prefix + ($result | ConvertTo-Json -Compress)) }
# Chrome finds a native host on Windows only through this registry folder, which belongs to the whole user: the real workers of this
# computer keep their entries here. A worker with a test browser (below) adds one of its own, named ..._relay_test_<12 hex digits>,
# and only the entry with the name of this fixture that points at its own manifest file is ever removed.
$nativeHosts = "HKCU:\Software\Google\Chrome\NativeMessagingHosts"
$realHostNames = @("com.ai_orchestrator.browser_gateway", "com.ai_orchestrator.browser_gateway_relay", "com.ai_orchestrator.browser_gateway_relay_home_base")
# What the real workers have registered: each entry, the manifest it names and that file hash. Read before and after, never written.
# Only an entry or manifest that is not there reads as absent. Any other failure (Windows refusing the read) is thrown: two refused
# reads would otherwise both say "absent" and compare equal, and that is no proof the entries were left alone.
function Read-RealRelay {
  $seen = [ordered]@{}
  foreach ($name in $realHostNames) {
    try { $entry = Get-ItemProperty -LiteralPath "$nativeHosts\$name" -ErrorAction Stop }
    catch [System.Management.Automation.ItemNotFoundException] { $seen[$name] = "absent"; continue }
    $manifest = "$($entry."(default)")"
    $hash = ""
    if ($manifest) {
      try { $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifest -ErrorAction Stop).Hash }
      catch [System.Management.Automation.ItemNotFoundException] { $hash = "" }
    }
    $seen[$name] = "$manifest|$hash"
  }
  return ($seen | ConvertTo-Json -Compress)
}
# Whether the real workers entries still read as $baseline: $null when there is no baseline or Windows refused a read, never a guess.
# Character for character: -ceq compares by language rules, under which a soft hyphen added to a path counts for nothing.
function Test-RealRelayUnchanged($baseline) {
  if (-not $baseline) { return $null }
  try { return [string]::Equals((Read-RealRelay), [string]$baseline, [StringComparison]::Ordinal) } catch { return $null }
}
# The copy of those entries a start with a test browser or a checkout program saved in the fixture: "" when there is none (a worker
# without either). A missing or empty file reads as none (empty only when a start was cut off writing it, before it touched any
# registry entry). Any other failure (Windows refusing the read) is thrown: a stop that took an
# unreadable copy for none would delete it, and with it the only record a later stop can compare the real entries against.
function Read-RelayBaseline {
  try { return "$(Get-Content -Raw -LiteralPath "$root\real-relay.before" -ErrorAction Stop)".Trim() }
  catch [System.Management.Automation.ItemNotFoundException] { return "" }
}
# The host name of this fixture test browser, worked out from the worker home as workerTestBrowserRelayHostName does. That
# lowers the case of the home as JavaScript does, which is the same as here only for plain ASCII text, so a home with any other
# character is thrown: its name cannot be known, and a caller must not take that for "no entry".
function Own-HostName {
  if ("$root\home" -cmatch "[^\x20-\x7E]") { throw "the fixture folder name is not plain ASCII, so the name of its test browser entry cannot be worked out" }
  $bytes = [Text.Encoding]::UTF8.GetBytes("$root\home".ToLowerInvariant())
  $digest = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))).Replace("-", "").Substring(0, 12).ToLowerInvariant()
  return "com.ai_orchestrator.browser_gateway_relay_test_$digest"
}
# Every entry under the host name $name, whatever its value, with the name compared as Windows compares key names (case aside).
# Only for saying whether any is left: one Own-HostKeys did not take still answers to that name, so the stop is not clean while
# it is there. A missing NativeMessagingHosts folder is none; any other failed read is thrown.
function Named-HostKeys($name) {
  try { $children = @(Get-ChildItem -LiteralPath $nativeHosts -ErrorAction Stop) } catch [System.Management.Automation.ItemNotFoundException] { return @() }
  @($children | Where-Object { [string]::Equals([string]$_.PSChildName, $name, [StringComparison]::OrdinalIgnoreCase) })
}
# The registry entry of this fixture test browser, if there is one. The rule is the worker one: its own host name, whose default
# value is plain text (REG_SZ) naming its own manifest file. Any other entry was not written by this worker and is left alone, also
# one that points into this folder and one whose value is of another type (an expandable REG_EXPAND_SZ among them), which the worker
# reads as belonging to another. The value is read unexpanded, as the worker reads it.
# The name and the value must be exactly, character for character, what the worker writes: the name itself and the manifest
# path it registers. A looser match here (PowerShell -eq, a path made full, trimmed text) also takes entries the worker calls
# another one: -eq compares by language rules, under which a soft hyphen or a zero-width joiner counts for nothing, and making
# a path full drops trailing dots, which the worker keeps. Taking fewer than the worker would is safe; taking more is not.
# A read that fails is not an empty answer: only a missing NativeMessagingHosts folder means there is no entry, and any other
# failure (listing the folder or reading the entry) is thrown to the caller, which must not take it for "none left".
function Own-HostKeys {
  $name = Own-HostName
  $own = "$root\home\test-browser\profile\NativeMessagingHosts\$name.json"
  @(Named-HostKeys $name | Where-Object {
    if (-not [string]::Equals([string]$_.PSChildName, $name, [StringComparison]::Ordinal)) { return $false }
    $value = $_.GetValue("", $null, "DoNotExpandEnvironmentNames")
    if ($null -eq $value -or $_.GetValueKind("").ToString() -ne "String") { return $false }
    [string]::Equals([string]$value, $own, [StringComparison]::Ordinal) })
}
# Only processes that run something in this fixture are touched: node.exe (and the cmd.exe that started it) and the test browser, chrome.exe, with the folder in its command line.
function OwnProcesses {
  $mark = $root + "\"
  @(Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq "node.exe" -or $_.Name -eq "cmd.exe" -or $_.Name -eq "chrome.exe") -and $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.IndexOf($mark, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
}
# This fixture worker, and only it: the node.exe running $root\dist\worker-agent\index.js whose parent is the cmd.exe Start-Worker
# launched, the one that sends its output to $root\worker.out. A leftover test browser or cmd.exe is not a worker; OwnProcesses
# finds those too, and is for ending them, never for saying a worker runs. $null when there is none.
function Find-Worker {
  $entry = "$root\dist\worker-agent\index.js"
  $all = @(Get-CimInstance Win32_Process)
  foreach ($p in $all) {
    if ($p.Name -ne "node.exe" -or -not $p.CommandLine -or $p.CommandLine.IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
    $parent = @($all | Where-Object { $_.ProcessId -eq $p.ParentProcessId }) | Select-Object -First 1
    if ($parent -and $parent.Name -eq "cmd.exe" -and $parent.CommandLine -and $parent.CommandLine.IndexOf("$root\worker.out", [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $p }
  }
  return $null
}
# Whether this fixture worker is running and was accepted by the coordinator, as the output of its own run says. That output is
# its own: its launcher empties worker.out as it starts the worker, and Start-Worker removes the output of an earlier run first.
function Test-WorkerRegistered {
  if (-not (Find-Worker)) { return $false }
  return [bool]((Test-Path -LiteralPath "$root\worker.out") -and (Select-String -LiteralPath "$root\worker.out" -Pattern "Registration accepted" -Quiet -ErrorAction SilentlyContinue))
}
function Read-NodeId {
  try { return (Get-Content -Raw -LiteralPath "$root\home\worker-node.json" -ErrorAction Stop | ConvertFrom-Json).nodeId } catch { return $null }
}
# Ends the fixture processes and says whether none is left. The folder is not touched.
function Stop-OwnProcesses {
  # taskkill complains about a process that has already gone (its parent took it down first); that is not a failure, and
  # to PowerShell its message is an error that would end this script. What counts is the check below.
  foreach ($p in OwnProcesses) { try { & taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null } catch { $null = $_ } }
  $deadline = (Get-Date).AddSeconds(15)
  while ((OwnProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
  return ((OwnProcesses).Count -eq 0)
}
function Stop-Fixture {
  # The node id is read before the folder goes: the copy keeps a record of the worker that signed in, which its owner must revoke.
  $nodeId = Read-NodeId
  $before = ""
  $baselineUnread = $false
  try { $before = Read-RelayBaseline } catch { $baselineUnread = $true }
  $processGone = Stop-OwnProcesses
  # The test browser host entry of this fixture, if there is one (Own-HostKeys).
  # It is gone only when a read after the removal succeeds and finds no entry under its name at all (Named-HostKeys), so one
  # left because it was not exactly ours keeps the stop unconfirmed too; a read that fails leaves it unconfirmed.
  $registryGone = $false
  try {
    foreach ($key in (Own-HostKeys)) { try { Remove-Item -LiteralPath $key.PSPath -Recurse -Force -ErrorAction Stop } catch { $null = $_ } }
    $registryGone = ((Named-HostKeys (Own-HostName)).Count -eq 0)
  } catch { $null = $_ }
  # The real workers entries are read again: a fixture that never had a test browser has no baseline and says nothing about them,
  # and one whose saved copy or fresh read Windows refused cannot say they are unchanged.
  $unchanged = Test-RealRelayUnchanged $before
  $relayUnread = $baselineUnread -or ($before -and ($null -eq $unchanged))
  # The folder holds what a later stop needs to answer truly (the node id and the real workers baseline), so it goes only once
  # the processes and the registry entry are confirmed gone and the real entries were read; otherwise it stays, and the next stop
  # tries again from it.
  if ($processGone -and $registryGone -and -not $relayUnread) {
    for ($try = 0; $try -lt 10 -and (Test-Path -LiteralPath $root); $try++) {
      try { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop } catch { Start-Sleep -Milliseconds 500 }
    }
  }
  # The registry entry belongs to the folder: it is gone only when both are.
  [pscustomobject]@{ processGone = $processGone; folderGone = ((-not (Test-Path -LiteralPath $root)) -and $registryGone); nodeId = $nodeId; registryGone = $registryGone; installedRelayUnchanged = $unchanged; relayUnread = [bool]$relayUnread }
}
# How long a start or a resume waits for the coordinator to accept the worker. Before it connects, the worker starts its relay
# and test browser and checks which AI tools this computer has, which took 52 to 60 seconds on the PC (29 December 2026): a
# 60 second wait removed workers that registered seconds later. The longest start bound below (240 seconds, 420 with a test
# browser) and the caller limit of a resume (5 minutes) still leave room for the copy and the clean-up around it.
$registerSeconds = 150
# Starts the worker from the config already in the fixture and waits for the coordinator to accept it, as the same node
# each time (its saved token is in its home). A stand-in Claude is in home\bin, which an isolated worker searches first itself.
function Start-Worker($seconds) {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) { return [pscustomobject]@{ ok = $false; reason = "Node is not installed on Windows"; process = $null } }
  $entry = "$root\dist\worker-agent\index.js"
  $config = "$root\home\worker-node.json"
  # Started through cmd.exe without any redirection of its own, which makes Windows start it by shell execution: it then
  # takes no handles from this script. A worker started with redirected output keeps the pipe to WSL open, so the caller
  # waits for the worker to end (it waited out the whole start bound). The environment, token included, is still passed on.
  $workerLine = "`"$node`" `"$entry`" --config `"$config`" > `"$root\worker.out`" 2> `"$root\worker.err`""
  # A worker made with remote checks has its own test-machine config; its jobs (and their agents) inherit this, so they read
  # it and never the real profile of the PC user.
  if (Test-Path -LiteralPath "$root\remote-checks\config.json") { $env:AIO_REMOTE_CHECKS_DIR = "$root\remote-checks" }
  # A worker made with a verified link trusts the authority of its copy, for this process and what it starts, and nothing else of this computer changes.
  # The worker is also told to verify: a setting of this computer that turns certificate checks off is not passed on to it.
  if (Test-Path -LiteralPath "$root\tls\ca.pem") { $env:NODE_EXTRA_CA_CERTS = "$root\tls\ca.pem"; Remove-Item -LiteralPath Env:NODE_TLS_REJECT_UNAUTHORIZED -ErrorAction SilentlyContinue }
  # The output of an earlier run (a held worker being resumed) goes first: cmd.exe opens the new file only some time after it
  # starts, and until then the wait below would read "Registration accepted" from the earlier worker as coming from this one.
  foreach ($log in @("$root\worker.out", "$root\worker.err")) {
    Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $log) { return [pscustomobject]@{ ok = $false; reason = "the output of the earlier worker ($log) could not be removed, so this start could not tell its own registration from the earlier one"; process = $null } }
  }
  $process = Start-Process -FilePath "cmd.exe" -ArgumentList @("/d", "/s", "/c", "`"$workerLine`"") -WorkingDirectory $root -WindowStyle Hidden -PassThru
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) { break }
    if ((Test-Path -LiteralPath "$root\worker.out") -and (Select-String -Path "$root\worker.out" -Pattern "Registration accepted" -Quiet -ErrorAction SilentlyContinue)) {
      return [pscustomobject]@{ ok = $true; reason = $null; process = $process }
    }
    Start-Sleep -Milliseconds 500
  }
  $tail = (Get-Content -Tail 4 -LiteralPath "$root\worker.out", "$root\worker.err" -ErrorAction SilentlyContinue) -join " | "
  if ($tail.Length -gt 600) { $tail = $tail.Substring($tail.Length - 600) }
  # Which of the two ended the wait, so a slow start is never mistaken for a worker that stopped.
  $why = if ($process.HasExited) { "the worker stopped (exit code $($process.ExitCode)) before it registered with the coordinator" } else { "the worker did not register with the coordinator within $seconds seconds" }
  return [pscustomobject]@{ ok = $false; reason = ($why + ": " + $tail); process = $process }
}
# Proof that the worker program, in this environment, really checks the certificate of the copy: a connection to the address of the copy
# made from Node with the authority succeeds as authorized, and the same connection without it is refused. A setting that turns
# the check off would let the second one through, and then nothing is proved. Says why not, or nothing.
function Test-VerifiedLink($address, $port) {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) { return "Node is not installed on Windows" }
  $probeFile = "$root\tls\probe.js"
  $probeText = @"
const tls = require("tls");
const socket = tls.connect({ host: process.argv[2], port: Number(process.argv[3]) });
let done = false;
function finish(result) {
  if (done) return;
  done = true;
  process.stdout.write(JSON.stringify(result) + "\n", function () { process.exit(0); });
}
socket.setTimeout(8000, function () { finish({ error: "timeout" }); });
socket.on("secureConnect", function () { finish({ connected: true, authorized: socket.authorized === true, protocol: socket.getProtocol() }); });
socket.on("error", function (err) { finish({ error: String(err.code || err.message).slice(0, 60) }); });
"@
  [IO.File]::WriteAllText($probeFile, $probeText, (New-Object Text.UTF8Encoding $false))
  $savedCa = $env:NODE_EXTRA_CA_CERTS
  $savedReject = $env:NODE_TLS_REJECT_UNAUTHORIZED
  $ErrorActionPreference = "Continue"
  try {
    # The environment the worker will have: the authority added, no switch that turns the check off.
    Remove-Item -LiteralPath Env:NODE_TLS_REJECT_UNAUTHORIZED -ErrorAction SilentlyContinue
    $env:NODE_EXTRA_CA_CERTS = "$root\tls\ca.pem"
    $with = (& $node $probeFile $address $port 2>&1 | Out-String)
    # The same, as the setting would leave it without the authority.
    Remove-Item -LiteralPath Env:NODE_EXTRA_CA_CERTS -ErrorAction SilentlyContinue
    $without = (& $node $probeFile $address $port 2>&1 | Out-String)
  } finally {
    $ErrorActionPreference = "Stop"
    if ($null -ne $savedCa) { $env:NODE_EXTRA_CA_CERTS = $savedCa } else { Remove-Item -LiteralPath Env:NODE_EXTRA_CA_CERTS -ErrorAction SilentlyContinue }
    if ($null -ne $savedReject) { $env:NODE_TLS_REJECT_UNAUTHORIZED = $savedReject } else { Remove-Item -LiteralPath Env:NODE_TLS_REJECT_UNAUTHORIZED -ErrorAction SilentlyContinue }
  }
  try { $withResult = $with.Trim() | ConvertFrom-Json } catch { return "the certificate probe gave no usable answer" }
  if (-not ($withResult.connected -eq $true -and $withResult.authorized -eq $true -and @("TLSv1.2", "TLSv1.3") -contains $withResult.protocol)) {
    return ("the certificate of the copy is not verified by its authority from this computer (" + ($withResult | ConvertTo-Json -Compress) + ")")
  }
  try { $withoutResult = $without.Trim() | ConvertFrom-Json } catch { return "the certificate probe without the authority gave no usable answer" }
  if ($withoutResult.connected -eq $true) { return "a connection without the authority was not refused, so this computer does not enforce the certificate check" }
  # Only a refusal because the chain is not trusted proves the check is on. A dropped connection, a timeout or any other
  # error would also stop the connection, and says nothing about the certificate check.
  if ($withoutResult.error -notmatch "^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|CERT_UNTRUSTED)$") {
    return ("the connection without the authority failed for a reason other than an untrusted certificate, so the certificate check is not proved (" + ($withoutResult | ConvertTo-Json -Compress) + ")")
  }
  return $null
}
# The node of an earlier worker this start ended to make its own (below), named in the answer, failed or ready, so the caller
# revokes it in the copy: once its folder is gone nothing else here knows it.
$replacedNodeId = $null
function Fail($reason) {
  $gone = Stop-Fixture
  Say ([ordered]@{ status = "failed"; reason = $reason; processGone = $gone.processGone; folderGone = $gone.folderGone; nodeId = $gone.nodeId; installedRelayUnchanged = $gone.installedRelayUnchanged; replacedNodeId = $replacedNodeId })
  exit 0
}
# The names of the test-host entries of this fixture, for a ready answer. A start with a test browser fails when they cannot be
# read, since its receipt names its entry; a worker without one has none to name.
function Own-HostKeyNames {
  try { return @((Own-HostKeys) | ForEach-Object { $_.PSChildName }) }
  catch { if ($wantBrowser) { Fail ("the test browser registry entry could not be read: " + $_.Exception.Message) }; return @() }
}
if ($Action -eq "stop") {
  $gone = Stop-Fixture
  $answer = [ordered]@{ status = "stopped"; processGone = $gone.processGone; folderGone = $gone.folderGone; nodeId = $gone.nodeId; registryGone = $gone.registryGone; installedRelayUnchanged = $gone.installedRelayUnchanged }
  if ($gone.relayUnread) { $answer["reason"] = "Windows refused reading the browser registrations of the real workers, or the copy of them saved when the worker started, so they could not be confirmed unchanged; the folder is kept for the next stop" }
  Say $answer
  exit 0
}
# A worker made with remote checks has a test-machine config of its own (below). These read its test-runs switch, or set it
# (dev-app.js worker-linux-space), so a full run in one of its jobs can be seen refusing with the Linux space configured but
# switched off. Only that file in this fixture is touched; the next run of a job reads it.
if ($Action -cmatch "^linux-space-(status|off|on)$") {
  $wanted = $Matches[1]
  $checksConfig = "$root\remote-checks\config.json"
  $linked = [ordered]@{ status = "failed"; reason = "that worker folder holds a link that leads elsewhere, so its test-machine config was not touched" }
  # A junction or symbolic link at any of these would take the read or the write out of this fixture.
  foreach ($path in $root, "$root\home", "$root\remote-checks", $checksConfig) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Say $linked; exit 0 }
  }
  if (-not (Test-Path -LiteralPath "$root\home\worker-node.json")) { Say ([ordered]@{ status = "failed"; reason = "there is no worker here for that port" }); exit 0 }
  if (-not (Test-Path -LiteralPath $checksConfig)) { Say ([ordered]@{ status = "failed"; reason = "that worker was not started with --remote-checks, so it has no test-machine config of its own" }); exit 0 }
  try {
    # A hard link is the same file under another name, perhaps outside this fixture, and carries no mark of its own, so
    # the config must have this one name only. Asked of fsutil: the LinkType of Get-Item is empty while the file is held open.
    $names = @(& fsutil.exe hardlink list $checksConfig)
    if ($LASTEXITCODE -ne 0) { throw "the names of the config could not be listed" }
    if ($names.Count -ne 1) { Say $linked; exit 0 }
    $machine = Get-Content -Raw -LiteralPath $checksConfig | ConvertFrom-Json
    if ($wanted -ne "status") {
      $machine | Add-Member -Force -NotePropertyName testRuns -NotePropertyValue ($wanted -eq "on")
      # Replaced in one step, so a run starting now reads the old file or the new one, never part of one. A file already
      # under the new name goes first: writing over it would write into whatever else it is (a hard link).
      [IO.File]::Delete("$checksConfig.next")
      try {
        [IO.File]::WriteAllText("$checksConfig.next", ($machine | ConvertTo-Json -Depth 3), (New-Object Text.UTF8Encoding $false))
        [IO.File]::Replace("$checksConfig.next", $checksConfig, [NullString]::Value)
      } finally {
        # Gone already when the replace worked; when it failed (the config held open by another program), the folder is
        # left as it was.
        [IO.File]::Delete("$checksConfig.next")
      }
      $machine = Get-Content -Raw -LiteralPath $checksConfig | ConvertFrom-Json
    }
  } catch { Say ([ordered]@{ status = "failed"; reason = "the test-machine config of that worker could not be read or written" }); exit 0 }
  Say ([ordered]@{ status = "linux-space"; testRuns = ($machine.testRuns -ne $false); label = "$($machine.label)"; workspace = "$root\work" })
  exit 0
}
# A held worker is only its processes ended: the folder, its saved node record and its token stay, so a resume is the same
# computer coming back, with whatever the copy kept for it (taking jobs, its limit, its project checks).
if ($Action -eq "hold" -or $Action -eq "resume") {
  if (-not (Test-Path -LiteralPath "$root\home\worker-node.json")) { Say ([ordered]@{ status = "failed"; reason = "there is no worker here for that port" }); exit 0 }
  if ($Action -eq "hold") {
    $processGone = Stop-OwnProcesses
    Say ([ordered]@{ status = "held"; processGone = $processGone; nodeId = (Read-NodeId); folder = $root })
    exit 0
  }
  # Kept as it is only when its worker runs and is registered. Anything else left in the folder (a test browser, a cmd.exe, a
  # worker that never registered) is ended first, so the worker started below is the only one there.
  if (Test-WorkerRegistered) { Say ([ordered]@{ status = "resumed"; joined = $true; nodeId = (Read-NodeId); folder = $root }); exit 0 }
  if (-not (Stop-OwnProcesses)) {
    Say ([ordered]@{ status = "failed"; reason = "what was left running of the earlier worker (its test browser, a cmd.exe or a worker that never registered) could not be ended"; processGone = $false; nodeId = (Read-NodeId) })
    exit 0
  }
  $resumed = Start-Worker $registerSeconds
  if (-not $resumed.ok) {
    # Back to held, so a failed resume leaves nothing running; the folder stays for a stop to remove.
    $processGone = Stop-OwnProcesses
    Say ([ordered]@{ status = "failed"; reason = $resumed.reason; processGone = $processGone; nodeId = (Read-NodeId) })
    exit 0
  }
  Say ([ordered]@{ status = "resumed"; joined = $false; nodeId = (Read-NodeId); folder = $root; pid = $resumed.process.Id })
  exit 0
}
if ($Action -ne "start") { Say ([ordered]@{ status = "failed"; reason = "unknown action" }); exit 0 }
if (-not $env:AIO_WORKER_TOKEN) { Say ([ordered]@{ status = "failed"; reason = "no pairing token reached Windows" }); exit 0 }
# The node id a new worker registers as, chosen and written down by the Linux side before it asked for this start, so a start
# whose answer is lost never leaves a node that only this folder knew (devapp-worker-do, winworker-<port>.starting).
if ($NodeId -cnotmatch "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$") { Say ([ordered]@{ status = "failed"; reason = "the start was not given a node id in the form expected" }); exit 0 }

# The one account this worker local Codex sign-in policy may name, or none. It comes from the caller as plain text and is
# checked again here, before it reaches a config file.
$wantPolicy = "$($env:AIO_WORKER_CODEX_IDENTITY)"
if ($wantPolicy -ne "" -and $wantPolicy -notmatch "^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,250}\.[A-Za-z]{2,24}$") { Say ([ordered]@{ status = "failed"; reason = "the Codex sign-in account is not a plain email address" }); exit 0 }
# A claude of its own for the worker (dev-app.js worker-start --claude-stand-in): a script that answers as signed in and
# does no work, and how many seconds a turn pretends to take. Both come from the caller and are checked again here.
$standIn = "$($env:AIO_WORKER_CLAUDE_STAND_IN)"
$standInSeconds = "$($env:AIO_WORKER_CLAUDE_STAND_IN_SECONDS)"
if ($standIn -ne "" -and ($standIn -notmatch "^[A-Za-z0-9+/=]{1,200000}$" -or $standInSeconds -notmatch "^[1-9][0-9]{0,3}$" -or [int]$standInSeconds -gt 3600)) {
  Say ([ordered]@{ status = "failed"; reason = "the stand-in Claude or its work time is not in the form expected" }); exit 0
}
$wantStandIn = if ($standIn -ne "") { $standInSeconds } else { "" }
# A test browser (dev-app.js worker-start --test-browser): the worker gets its own Chrome for Testing and a private copy of the browser
# extension that connects to a native host name of this fixture only. It runs the worker program built from the checkout, which is
# the one that knows how to do that.
$browserFlag = "$($env:AIO_WORKER_TEST_BROWSER)"
if ($browserFlag -ne "" -and $browserFlag -ne "1") { Say ([ordered]@{ status = "failed"; reason = "the test browser option is not in the form expected" }); exit 0 }
$wantBrowser = $browserFlag -eq "1"
# The worker program of the checkout on the sign-ins of this computer (dev-app.js worker-start --checkout-program).
$checkoutFlag = "$($env:AIO_WORKER_CHECKOUT_PROGRAM)"
if ($checkoutFlag -ne "" -and $checkoutFlag -ne "1") { Say ([ordered]@{ status = "failed"; reason = "the checkout program option is not in the form expected" }); exit 0 }
$wantCheckout = $checkoutFlag -eq "1"
# Remote checks (dev-app.js worker-start --remote-checks): a key for this worker alone, the host key of the Linux space, the
# user to sign in as and the port of sshd. All four come from the Linux side and are checked again here.
$checksKey = "$($env:AIO_WORKER_CHECKS_KEY)"
$checksHostKey = "$($env:AIO_WORKER_CHECKS_HOSTKEY)"
$checksUser = "$($env:AIO_WORKER_CHECKS_USER)"
$checksPort = "$($env:AIO_WORKER_CHECKS_PORT)"
$wantChecks = $checksKey -ne ""
if ($wantChecks -and ($checksKey -notmatch "^[A-Za-z0-9+/=]{1,4000}$" -or $checksHostKey -notmatch "^ssh-ed25519 [A-Za-z0-9+/=]{1,200}$" `
    -or $checksUser -notmatch "^[a-z_][a-z0-9_-]{0,31}$" -or $checksPort -notmatch "^[0-9]{1,5}$" -or [int]$checksPort -lt 1 -or [int]$checksPort -gt 65535)) {
  Say ([ordered]@{ status = "failed"; reason = "the remote-checks key, host key, user or port is not in the form expected" }); exit 0
}
# A stand-in worker (and one with a test browser) runs the worker program built from the checkout that asked for it (a gzip file the Linux side put in
# this temp folder), not the installed one: the installed program may be older than the code that keeps a stand-in worker
# off the real sign-ins of this computer. --checkout-program sends it too, for a worker that keeps those sign-ins. Without any
# of the three the installed program is copied as it is and no file is sent.
# The hash of the file tells a fixture that is already running whether it holds this same build.
$bundleHash = ""
if ($wantStandIn -ne "" -or $wantBrowser -or $wantCheckout) {
  if (-not $Bundle -or -not (Test-Path -LiteralPath $Bundle)) { Say ([ordered]@{ status = "failed"; reason = "a stand-in worker, a test browser and a checkout program need the worker program built from the checkout, and none reached Windows" }); exit 0 }
  $bundleHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Bundle).Hash
}
# A test browser loads the browser extension sent from the same checkout (unpacked by the Linux side into this temp folder), never
# the installed worker one; the hash of what was sent is part of the build a running fixture must hold to be joined.
if ($wantBrowser) {
  if (-not $Extension -or -not (Test-Path -LiteralPath "$Extension\manifest.json") -or $ExtensionHash -cnotmatch "^[0-9a-f]{64}$") { Say ([ordered]@{ status = "failed"; reason = "the test browser needs the browser extension from the checkout, and none reached Windows" }); exit 0 }
  $bundleHash = "$bundleHash $ExtensionHash"
}
# A copy on another computer is reached at the Tailscale address of that computer, and only there: 100.64.0.0/10, checked again here.
$remoteHost = $CoordinatorHost -ne "none"
if ($remoteHost) {
  $parsedHost = $null
  if (-not [Net.IPAddress]::TryParse($CoordinatorHost, [ref]$parsedHost) -or $parsedHost.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork `
      -or $CoordinatorHost -ne $parsedHost.ToString() -or $parsedHost.GetAddressBytes()[0] -ne 100 -or $parsedHost.GetAddressBytes()[1] -lt 64 -or $parsedHost.GetAddressBytes()[1] -gt 127) {
    Say ([ordered]@{ status = "failed"; reason = "the coordinator address is not a Tailscale address" }); exit 0
  }
}
# Verified TLS (dev-app.js worker-start --tls): the public certificate of the one-day authority of the copy, base64 of its PEM, which
# the worker trusts for its own process only. Only for a copy on another computer, and only a single certificate that is an authority.
$tlsCa = "$($env:AIO_WORKER_TLS_CA)"
$wantTls = $tlsCa -ne ""
$tlsBytes = $null
$tlsHash = ""
if ($wantTls) {
  if (-not $remoteHost) { Say ([ordered]@{ status = "failed"; reason = "a verified link is only for a copy on another computer" }); exit 0 }
  if ($tlsCa -notmatch "^[A-Za-z0-9+/=]{100,12000}$") { Say ([ordered]@{ status = "failed"; reason = "the certificate authority is not in the form expected" }); exit 0 }
  try {
    $tlsBytes = [Convert]::FromBase64String($tlsCa)
    $tlsText = [Text.Encoding]::UTF8.GetString($tlsBytes)
    if (([regex]::Matches($tlsText, "-----BEGIN ")).Count -ne 1 -or $tlsText -notmatch "^-----BEGIN CERTIFICATE-----") { throw "not one certificate" }
    $tlsCert = New-Object Security.Cryptography.X509Certificates.X509Certificate2(,$tlsBytes)
    $isAuthority = @($tlsCert.Extensions | Where-Object { $_ -is [Security.Cryptography.X509Certificates.X509BasicConstraintsExtension] -and $_.CertificateAuthority }).Count -gt 0
    if (-not $isAuthority) { throw "not an authority" }
  } catch { Say ([ordered]@{ status = "failed"; reason = "the certificate authority sent is not one valid authority certificate" }); exit 0 }
  $tlsHash = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($tlsBytes))).Replace("-", "")
}
$scheme = if ($wantTls) { "wss" } else { "ws" }
# The fixture worker already running for this coordinator and registered (Test-WorkerRegistered), with the same policy, is joined;
# anything else of ours, leftover test browser and cmd.exe included, is replaced.
$config = Join-Path $root "home\worker-node.json"
if ((Test-WorkerRegistered) -and (Test-Path -LiteralPath $config)) {
  $existing = Get-Content -Raw -LiteralPath $config | ConvertFrom-Json
  $havePolicy = if ($existing.codexDeviceLogin -and $existing.codexDeviceLogin.enabled -eq $true) { "$($existing.codexDeviceLogin.expectedIdentity)" } else { "" }
  $sameUrl = if ($remoteHost) { $existing.coordinatorUrl -ceq "${scheme}://${CoordinatorHost}:$CoordinatorPort" } else { $existing.coordinatorUrl -match "^ws://[0-9.]+:$CoordinatorPort$" }
  $haveTlsHash = if (Test-Path -LiteralPath "$root\tls\ca.pem") { (Get-FileHash -Algorithm SHA256 -LiteralPath "$root\tls\ca.pem").Hash } else { "" }
  $haveStandIn = ""
  if (Test-Path -LiteralPath "$root\home\bin\claude-stand-in.json") { $haveStandIn = "$((Get-Content -Raw -LiteralPath "$root\home\bin\claude-stand-in.json" | ConvertFrom-Json).workSeconds)" }
  $haveBundle = ""
  if (Test-Path -LiteralPath "$root\bundle.sha256") { $haveBundle = (Get-Content -Raw -LiteralPath "$root\bundle.sha256").Trim() }
  $haveChecks = Test-Path -LiteralPath "$root\remote-checks\config.json"
  $haveBrowser = [bool]($existing.extensionRelay -and $existing.extensionRelay.testBrowserPath)
  $haveIsolated = ($existing.isolatedProviderState -eq $true)
  if ($havePolicy -ceq $wantPolicy -and $sameUrl -and $haveStandIn -ceq $wantStandIn -and $haveBundle -ceq $bundleHash -and $haveChecks -eq $wantChecks -and $haveBrowser -eq $wantBrowser -and $haveIsolated -eq ($wantStandIn -ne "" -or $wantBrowser) -and $haveTlsHash -ieq $tlsHash `
      -and ((-not $wantTls) -or -not (Test-VerifiedLink $CoordinatorHost $CoordinatorPort))) {
    # The same facts as a fresh start gives, checked against what the real workers had registered when this fixture began.
    $joinUnchanged = $null
    try { $joinUnchanged = Test-RealRelayUnchanged (Read-RelayBaseline) } catch { $null = $_ }
    Say ([ordered]@{ status = "ready"; joined = $true; nodeId = $existing.nodeId; name = $existing.name; folder = $root; workspace = "$root\work"; codexLoginPolicy = ($wantPolicy -ne ""); claudeStandIn = ($wantStandIn -ne ""); remoteChecks = $wantChecks; testBrowser = $wantBrowser; checkoutProgram = $wantCheckout; tls = $wantTls; tlsEnforced = $wantTls; coordinatorUrl = $existing.coordinatorUrl
      hostKeys = @(Own-HostKeyNames); installedRelayUnchanged = $joinUnchanged; extensionSha256 = $ExtensionHash })
    exit 0
  }
}
$replaced = Stop-Fixture
# A folder that is still there holds an earlier worker whose processes or registry entry could not be confirmed gone, or whose
# real workers registrations could not be read (and the record a later stop needs), so no new worker is made over it.
if (Test-Path -LiteralPath $root) { Fail "an earlier worker for this port could not be confirmed removed (its processes, its test browser registry entry, or the check of the real workers browser registrations)" }
$replacedNodeId = $replaced.nodeId

# Harness names the task after the home of the worker (scripts\windows\worker-home.ps1): plain for the default home, with
# an 8 digit suffix for any other. The update tasks have a longer name. An enabled task is preferred to a disabled one.
$task = Get-ScheduledTask -TaskName "AI Orchestrator Worker*" -ErrorAction SilentlyContinue |
  Where-Object { $_.TaskName -cmatch "^AI Orchestrator Worker( [0-9a-f]{8})?$" } |
  Where-Object { $from = ($_.Actions | Select-Object -First 1).WorkingDirectory; $from -and (Test-Path -LiteralPath "$from\dist\worker-agent\index.js") } |
  Sort-Object { $_.State -eq "Disabled" } | Select-Object -First 1
$installed = if ($task) { ($task.Actions | Select-Object -First 1).WorkingDirectory } else { $null }
if (-not $installed -or -not (Test-Path -LiteralPath "$installed\dist\worker-agent\index.js")) { Fail "the installed Windows worker was not found" }
# What the bundle loads from node_modules (build-worker-agent.ts), and what those need. Outside Harness the electron
# package only gives the path of its program, so a stand-in saying the same stays small and starts no download.
$modules = [ordered]@{ "better-sqlite3" = @("deps", "src"); "node-pty" = @(); "bindings" = @(); "file-uri-to-path" = @() }
foreach ($module in $modules.Keys) {
  if (-not (Test-Path -LiteralPath "$installed\node_modules\$module")) { Fail "the installed worker has no $module to copy" }
}
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { Fail "Node is not installed on Windows" }

$null = New-Item -ItemType Directory -Force -Path "$root\home", "$root\work", "$root\dist\worker-agent", "$root\node_modules"
# What the real workers have registered before this fixture touches anything, so the stop (and the ready answer) can say they are unchanged.
# A start that must later say they are unchanged fails when Windows refuses this read; any other start only says nothing about them.
$realRelayBefore = $null
try { $realRelayBefore = Read-RealRelay } catch { if ($wantBrowser -or $wantCheckout) { Fail ("the browser registrations of the real workers could not be read: " + $_.Exception.Message) } }
if ($wantBrowser -or $wantCheckout) { [IO.File]::WriteAllText("$root\real-relay.before", $realRelayBefore, (New-Object Text.UTF8Encoding $false)) }
function Copy-Tree($from, $to, $skip) {
  if ($skip.Count -gt 0) { & robocopy.exe $from $to /E /NFL /NDL /NJH /NJS /NP /XD $skip | Out-Null }
  else { & robocopy.exe $from $to /E /NFL /NDL /NJH /NJS /NP | Out-Null }
  if ($LASTEXITCODE -ge 8) { Fail "copying $from failed" }
}
Copy-Tree "$installed\dist\worker-agent" "$root\dist\worker-agent" @()
Remove-Item -LiteralPath "$root\dist\worker-agent\index.prev.js" -Force -ErrorAction SilentlyContinue
if ($Bundle -ne "") {
  # The checkout build replaces the installed program; its other files (hooks, the rtk tool) are the installed ones.
  $packed = [IO.File]::OpenRead($Bundle)
  try {
    $unpacker = New-Object IO.Compression.GZipStream($packed, [IO.Compression.CompressionMode]::Decompress)
    $program = [IO.File]::Create("$root\dist\worker-agent\index.js")
    try { $unpacker.CopyTo($program) } finally { $program.Close(); $unpacker.Close() }
  } catch { Fail "the worker program built from the checkout could not be unpacked" } finally { $packed.Close() }
  # The commit stamp copied beside it names the installed program, which this is not.
  Remove-Item -LiteralPath "$root\dist\worker-agent\.source-commit" -Force -ErrorAction SilentlyContinue
}
foreach ($module in $modules.Keys) { Copy-Tree "$installed\node_modules\$module" "$root\node_modules\$module" $modules[$module] }
if ($wantTls) {
  # In the worker folder, so every route that removes the folder (stop, the copy stopping, the 4-hour tidy) removes it. The worker
  # trusts it through its own process environment (Start-Worker); nothing is added to any certificate store of this computer.
  $null = New-Item -ItemType Directory -Force -Path "$root\tls"
  [IO.File]::WriteAllBytes("$root\tls\ca.pem", $tlsBytes)
  $env:NODE_EXTRA_CA_CERTS = "$root\tls\ca.pem"
}

$utf8 = New-Object Text.UTF8Encoding $false
$chromeExe = $null
if ($wantBrowser) {
  # The worker finds its extension at resources\browser-extension beside dist\ (browser-extension-folder.ts). Its test browser loads a
  # private copy of it that connects to a host name of this fixture only; this is the plain source of that copy, from the checkout.
  Copy-Tree $Extension "$root\resources\browser-extension" @()
  # Chrome for Testing, the pinned build, into this fixture (stable Chrome ignores a loaded extension, and is the everyday browser of a person).
  $npx = (Get-Command npx.cmd -ErrorAction SilentlyContinue).Source
  if (-not $npx) { Fail "npx is not installed on Windows, so Chrome for Testing could not be fetched" }
  $ErrorActionPreference = "Continue"
  $fetched = & $npx --yes "@puppeteer/browsers@3.3.2" install "chrome@159.0.8154.59" --path "$root\cft" 2>&1 | Out-String
  $ErrorActionPreference = "Stop"
  $fetchedLine = ($fetched -split "\r?\n" | Where-Object { $_ -like "chrome@159.0.8154.59 *" } | Select-Object -Last 1)
  if (-not $fetchedLine) { Fail "Chrome for Testing could not be fetched into the fixture" }
  $chromeExe = $fetchedLine.Substring("chrome@159.0.8154.59 ".Length).Trim()
  if (-not $chromeExe.StartsWith("$root\cft\", [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $chromeExe)) { Fail "the Chrome for Testing that was fetched is not where the fixture expects it" }
}
$null = New-Item -ItemType Directory -Force -Path "$root\node_modules\electron"
[IO.File]::WriteAllText("$root\node_modules\electron\package.json", "{`"name`":`"electron`",`"version`":`"0.0.0`",`"main`":`"index.js`"}", $utf8)
[IO.File]::WriteAllText("$root\node_modules\electron\index.js", "module.exports = " + ("$installed\node_modules\electron\dist\electron.exe" | ConvertTo-Json) + ";", $utf8)
[IO.File]::WriteAllText("$root\.aio-worker-home", "$root\home", $utf8)
if ($standIn -ne "") {
  # The own command folder of the worker (isolatedProviderState below): the worker searches it before every installed CLI, so
  # this is the `claude` its sign-in check and its turns run, never the one installed on this computer. Harness runs the
  # script named in claude.cmd directly, so the launcher carries nothing else; the settings file beside the script says
  # it is the Claude of a worker and how long a turn takes.
  $bin = "$root\home\bin"
  $null = New-Item -ItemType Directory -Force -Path $bin
  try { $standInBytes = [Convert]::FromBase64String($standIn) } catch { Fail "the stand-in Claude was not valid base64" }
  [IO.File]::WriteAllBytes("$bin\claude-stand-in.js", $standInBytes)
  [IO.File]::WriteAllText("$bin\claude-stand-in.json", ([ordered]@{ mode = "work"; workSeconds = [int]$standInSeconds } | ConvertTo-Json -Compress), $utf8)
  [IO.File]::WriteAllText("$bin\claude.cmd", "@echo off`r`n`"$node`" `"$bin\claude-stand-in.js`" %*`r`n", $utf8)
}
# Whatever the build was sent for (a stand-in, a test browser or both; with a test browser it covers the extension too): a repeat start with the same build joins this worker.
if ($bundleHash -ne "") { [IO.File]::WriteAllText("$root\bundle.sha256", $bundleHash, $utf8) }
# The copy runs in the Linux space on this PC. Windows normally reaches a port there on its own loopback (WSL copies the
# listener over). When that forwarding is off or does not cover the port, the Linux address given in LinuxAddress (the
# copy listens on every address) is the other way in; the worker is pointed at whichever answers.
function Test-Reach($address, $port = $CoordinatorPort) {
  $probe = New-Object Net.Sockets.TcpClient
  try {
    $connecting = $probe.BeginConnect($address, [int]$port, $null, $null)
    return ($connecting.AsyncWaitHandle.WaitOne(3000) -and $probe.Connected)
  } catch { return $false } finally { $probe.Close() }
}
$tried = @("127.0.0.1")
if ($LinuxAddress -match "^[0-9]{1,3}(\.[0-9]{1,3}){3}$" -and $LinuxAddress -notlike "127.*") { $tried += $LinuxAddress }
# A copy on another computer is never on the loopback or Linux space here: only its own Tailscale address is tried.
if ($remoteHost) { $tried = @($CoordinatorHost) }
$coordinatorHost = $tried | Where-Object { Test-Reach $_ } | Select-Object -First 1
if (-not $coordinatorHost) { Fail ("Windows cannot reach the coordinator on port $CoordinatorPort (tried " + ($tried -join ", ") + ")") }

# Remote checks: this worker gets a test-machine config of its own, in its own folder, naming the Linux space of this PC and a key
# that only this worker holds. Its jobs find it through AIO_REMOTE_CHECKS_DIR (Start-Worker), so the real profile of the PC
# user is never read or changed. The public half of the key is in authorized_keys of the Linux user until the stop removes it.
if ($wantChecks) {
  $checksDir = "$root\remote-checks"
  $sshProgram = (Get-Command ssh.exe -ErrorAction SilentlyContinue).Source
  if (-not $sshProgram) { Fail "Windows has no OpenSSH client (ssh.exe) for the worker to reach the Linux space with" }
  $sshAddress = @("127.0.0.1", $LinuxAddress) | Where-Object { $_ -match "^[0-9]{1,3}(\.[0-9]{1,3}){3}$" } | Where-Object { Test-Reach $_ $checksPort } | Select-Object -First 1
  if (-not $sshAddress) { Fail "Windows cannot reach ssh on the Linux space, port $checksPort (tried 127.0.0.1 and $LinuxAddress)" }
  $null = New-Item -ItemType Directory -Force -Path $checksDir
  $keyFile = "$checksDir\id_ed25519"
  try { [IO.File]::WriteAllBytes($keyFile, [Convert]::FromBase64String($checksKey)) } catch { Fail "the remote-checks key could not be written" }
  # ssh refuses a key other accounts can read: leave the owner alone on it.
  & icacls.exe $keyFile /inheritance:r /grant:r ("{0}:(F)" -f [Security.Principal.WindowsIdentity]::GetCurrent().Name) | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "the remote-checks key could not be made private to its owner" }
  $slash = $checksDir -replace "\\", "/"
  [IO.File]::WriteAllText("$checksDir\known_hosts", "[$sshAddress]:$checksPort $checksHostKey`n", $utf8)
  $sshConfig = @("Host aio-lt-linux-space", "  HostName $sshAddress", "  Port $checksPort", "  User $checksUser", "  IdentityFile `"$slash/id_ed25519`"",
    "  IdentitiesOnly yes", "  UserKnownHostsFile `"$slash/known_hosts`"", "  StrictHostKeyChecking yes", "  BatchMode yes", "") -join "`n"
  [IO.File]::WriteAllText("$checksDir\ssh_config", $sshConfig, $utf8)
  $machine = [ordered]@{ host = "aio-lt-linux-space"; label = ("the Windows PC" + [char]39 + "s Linux space"); sshConfig = "$checksDir\ssh_config"; ssh = $sshProgram; queueChecks = $true }
  [IO.File]::WriteAllText("$checksDir\config.json", ($machine | ConvertTo-Json -Depth 3), $utf8)
  # Proof the key works before the worker starts: the same ssh and config file a test run will use.
  $ErrorActionPreference = "Continue"
  $proof = & $sshProgram -F "$checksDir\ssh_config" -T -o ConnectTimeout=15 aio-lt-linux-space "echo aio-remote-checks-ok" 2>&1 | Out-String
  $ErrorActionPreference = "Stop"
  if ($proof -notmatch "aio-remote-checks-ok") { Fail ("Windows could not sign in to the Linux space with the worker key: " + (($proof -replace "[^A-Za-z0-9 .:_/@-]", " ").Trim() | Select-Object -First 1)) }
}

# Room for a forced parent session plus its side chat and a spare: with one slot the side chat is refused as "at capacity".
$settings = [ordered]@{
  nodeId = $NodeId; name = "lt-disposable-windows-worker"; coordinatorUrl = "${scheme}://${coordinatorHost}:$CoordinatorPort"; namespace = "default"
  maxConcurrentInstances = 4; workingDirectories = @("$root\work"); reconnectIntervalMs = 5000; heartbeatIntervalMs = 10000
  fileTransfer = @{ enabled = $false }; autoUpdate = @{ enabled = $false }
}
# Worker-local only: the coordinator cannot switch this on. The worker still refuses the route on a link that is not
# verified TLS, and the login lands in this fixture home, which the stop removes with the rest of the folder.
if ($wantPolicy -ne "") { $settings["codexDeviceLogin"] = [ordered]@{ enabled = $true; expectedIdentity = $wantPolicy } }
# With the stand-in Claude or a test browser the worker keeps its sign-ins and account folders in this fixture, so its start-up
# capability and sign-in checks never read or report the real Claude or Codex accounts of this computer. File only, like the policy above.
if ($wantStandIn -ne "" -or $wantBrowser) { $settings["isolatedProviderState"] = $true }
# A test browser: browser automation makes the copy count this node as a browser computer, and the relay with testBrowserPath gives it
# its own browser and native host name. File only: the coordinator cannot set either, and the worker refuses the default home.
if ($wantBrowser) {
  $settings["browserAutomation"] = [ordered]@{ enabled = $true; headless = $true; chromePath = $chromeExe; profileDir = "$root\home\automation-profile" }
  # testBrowserSharedTab opens the worker own local sign-in page (a username and a password box, no secret, posts nowhere) and shares it
  # as a tab, so the copy has a harmless tab to preflight against.
  $settings["extensionRelay"] = [ordered]@{ enabled = $true; legacyNameRegistration = $false; testBrowserPath = $chromeExe; testBrowserSharedTab = $true }
}
[IO.File]::WriteAllText($config, ($settings | ConvertTo-Json -Depth 5), $utf8)

$entry = "$root\dist\worker-agent\index.js"
# A native program writing to stderr is an error to PowerShell while it is set to stop; here the text is wanted.
$ErrorActionPreference = "Continue"
$check = & $node $entry --self-check --config $config 2>&1 | Out-String
$checkCode = $LASTEXITCODE
$ErrorActionPreference = "Stop"
if ($checkCode -ne 0) { Fail ("the copied worker did not pass its own check: " + (($check -replace "\s+", " ").Trim() | Select-Object -First 1).Substring(0, [Math]::Min(500, $check.Length))) }
if ($wantTls) {
  $linkProblem = Test-VerifiedLink $coordinatorHost $CoordinatorPort
  if ($linkProblem) { Fail $linkProblem }
}
$started = Start-Worker $registerSeconds
if ($started.ok) {
  Say ([ordered]@{ status = "ready"; joined = $false; nodeId = $NodeId; name = $settings.name; folder = $root; workspace = "$root\work"; pid = $started.process.Id; codexLoginPolicy = ($wantPolicy -ne ""); claudeStandIn = ($wantStandIn -ne ""); remoteChecks = $wantChecks; checkoutProgram = $wantCheckout; tls = $wantTls; tlsEnforced = $wantTls; coordinatorUrl = $settings.coordinatorUrl
    testBrowser = $wantBrowser; hostKeys = @(Own-HostKeyNames); installedRelayUnchanged = (Test-RealRelayUnchanged $realRelayBefore); extensionSha256 = $ExtensionHash; replacedNodeId = $replacedNodeId })
  exit 0
}
Fail $started.reason
'

# Runs the Windows script for one action and prints its result as this file's own result line. The token reaches Windows
# only as an environment variable (WSLENV), never in a command line or a file.
winworker_ps() {
  local action="$1" port="$2" coordinator="${3:-0}" tailnet="${4:-none}" node="${5:-}" temp temp_here script out line linux_address bundle_args extension_dir
  cd "$WINDOWS_MOUNT/c" 2>/dev/null || true
  temp="$(run_windows "$WINDOWS_POWERSHELL" -NoProfile -NonInteractive -Command '[IO.Path]::GetTempPath()' 2>/dev/null < /dev/null | tr -d '\r')"
  case "$temp" in [A-Za-z]:\\*) ;; *) devapp_result failed 'Windows did not say where its temp folder is'; return 0 ;; esac
  # C:\Users\me\Temp\ is /mnt/c/Users/me/Temp/ here.
  temp_here="$WINDOWS_MOUNT/$(printf '%s' "${temp:0:1}" | tr '[:upper:]' '[:lower:]')/$(printf '%s' "${temp:3}" | tr '\\' '/')"
  [ -n "$temp_here" ] && [ -d "$temp_here" ] || { devapp_result failed 'the Windows temp folder is not reachable from here'; return 0; }
  script="aio-lt-winworker-$port.ps1"
  # The worker program of a stand-in worker goes beside the script, in the same temp folder, and is removed with it.
  bundle_args=()
  if [ "$action" = start ] && [ -n "${AIO_WORKER_BUNDLE_FILE:-}" ]; then
    cp -- "$AIO_WORKER_BUNDLE_FILE" "$temp_here/aio-lt-winworker-$port.bundle.gz" || { devapp_result failed 'the worker program could not be put in the Windows temp folder'; return 0; }
    bundle_args=(-Bundle "${temp}aio-lt-winworker-$port.bundle.gz")
  fi
  [ -z "$node" ] || bundle_args+=(-NodeId "$node")
  # The browser extension of a worker with a test browser, unpacked here (Windows needs no tool for it) into the same temp folder,
  # with the hash of the archive that was sent, which the Windows side reports back and keeps as part of the build.
  extension_dir="$temp_here/aio-lt-winworker-$port.extension"
  rm -rf -- "$extension_dir"
  if [ "$action" = start ] && [ -n "${AIO_WORKER_EXTENSION_FILE:-}" ]; then
    { mkdir -- "$extension_dir" && tar --no-same-owner -xzf "$AIO_WORKER_EXTENSION_FILE" -C "$extension_dir"; } 2>/dev/null \
      || { rm -rf -- "$extension_dir" "$temp_here/aio-lt-winworker-$port.bundle.gz"; devapp_result failed 'the browser extension could not be put in the Windows temp folder'; return 0; }
    bundle_args+=(-Extension "${temp}aio-lt-winworker-$port.extension" -ExtensionHash "$(sha256 "$AIO_WORKER_EXTENSION_FILE" | cut -c1-64)")
  fi
  # This Linux space's own address, the second way for Windows to reach the coordinator; a stop needs none, and a copy on
  # another computer is reached only at that computer's Tailscale address. A worker with remote checks needs it too, to
  # reach this space's ssh, whichever computer its copy is on.
  [ "$action" != start ] || { [ "$tailnet" != none ] && [ -z "${AIO_WORKER_CHECKS:-}" ]; } || linux_address="$(linux_space_address)"
  # Without its script Windows runs nothing, so this is a refusal (no processGone), like the ones above (devapp-worker-do).
  if ! printf '%s\n' "$WINWORKER_PS" 2>/dev/null > "$temp_here/$script"; then
    rm -f -- "$temp_here/$script" "$temp_here/aio-lt-winworker-$port.bundle.gz" 2>/dev/null
    rm -rf -- "$extension_dir" 2>/dev/null
    devapp_result failed 'the worker script could not be put in the Windows temp folder'
    return 0
  fi
  out="$(run_windows "$WINDOWS_POWERSHELL" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$temp$script" \
    -Action "$action" -Port "$port" -CoordinatorPort "$coordinator" -LinuxAddress "${linux_address:-none}" -CoordinatorHost "$tailnet" ${bundle_args[@]+"${bundle_args[@]}"} 2>&1 < /dev/null | tr -d '\r')"
  rm -f -- "$temp_here/$script" "$temp_here/aio-lt-winworker-$port.bundle.gz"
  rm -rf -- "$extension_dir"
  line="$(printf '%s\n' "$out" | grep '^AIO_WINWORKER_RESULT ' | tail -n 1)"
  if [ -n "$line" ]; then
    printf '%s%s\n' "$RESULT_PREFIX" "${line#AIO_WINWORKER_RESULT }"
  else
    # What Windows said, cut to plain characters so it can sit in the answer's text.
    line="$(printf '%s' "$out" | tr '\n' ' ' | tr -cd 'A-Za-z0-9 .:_/-' | cut -c1-200)"
    # Whatever the Windows side did before it stopped answering is not known, so this is no refusal (devapp-worker-do).
    printf '%s{"status":"failed","reason":"%s","processGone":null}\n' "$RESULT_PREFIX" "the Windows side gave no answer${line:+: $line}"
  fi
}

# Whether this computer has a Windows side to run a worker on.
winworker_available() { [ -x "$WINDOWS_POWERSHELL" ]; }

# This computer's first IPv4 address that is not loopback, or nothing.
linux_space_address() {
  hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' | grep -v '^127\.' | head -n 1
}

# Whether something here accepts connections on <port>, on loopback or on this computer's own address (a server set to
# listen on that address only). Both are this computer's own, so a connection is accepted or refused at once.
port_listens_here() {
  local address
  for address in 127.0.0.1 $(linux_space_address); do
    (exec 3<>"/dev/tcp/$address/$1") 2>/dev/null && return 0
  done
  return 1
}

# Whether $1 is an IPv4 address in 100.64.0.0/10, the range Tailscale gives its machines. A disposable worker on another
# computer is only ever pointed at an address in it, never at a public, LAN or loopback one.
is_tailnet_address() {
  local octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  printf '%s' "$1" | grep -Eq "^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.$octet\.$octet\$"
}

# This computer's own first Tailscale address, or nothing. AIO_TAILNET_ADDRESSES (space-separated) stands in for the
# interfaces and is only set by the tests; set but empty means this computer has none, whatever its real interfaces hold.
tailnet_address() {
  local candidate listed
  if [ -n "${AIO_TAILNET_ADDRESSES+set}" ]; then
    listed="$AIO_TAILNET_ADDRESSES"
  elif [ "$MAC" = 1 ]; then
    listed="$(ifconfig 2>/dev/null | awk '$1 == "inet" { print $2 }')"
  else
    listed="$(hostname -I 2>/dev/null)"
  fi
  for candidate in $listed; do
    is_tailnet_address "$candidate" && { printf '%s' "$candidate"; return 0; }
  done
  return 1
}

# A worker made for a copy on another computer has no copy here to take it down. Its marker records when it was made and by
# which start; one past the standard limit (the copy's own, so the copy is gone by then) is stopped here if that start's
# worker is still the one on the port. The marker's time and start are read under the worker's lock (devapp-worker-do
# expired-remote), so a start that replaces the marker meanwhile is never taken for the expired one.
winworker_tidy_remote() {
  local marker port
  for marker in "$DEVAPPS"/winworker-*.remote; do
    [ -f "$marker" ] || continue
    port="${marker##*/winworker-}"
    port="${port%.remote}"
    devapp_port_ok "$port" || continue
    winworker_available || continue
    with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do stop "$port" expired-remote forget-node > /dev/null
  done
}

# Removes a copy's Windows worker as the copy goes, if it made one and it is still the one on the port: the copy's mark names
# the start that made it, and devapp-worker-do reads it under the worker's lock (copy-mark) and stops only that start's
# worker; a mark gone by then names no worker, so none is stopped. Says so plainly when that could not be confirmed. The
# copy's folder, and the worker's mark in it, goes next, so an unconfirmed stop (including one where PowerShell could not be
# reached just now) leaves a winworker-<port>.remote mark dated a lifetime back instead (`copy-stopped` where a copy
# elsewhere has its address, written by devapp-worker-do under the lock): the next tidy here tries the stop again.
winworker_stop_for_copy() {
  local dir="$1" port="${1##*/}" result code
  [ ! -f "$dir/queue-owner" ] || return 0
  if [ ! -f "$dir/winworker" ]; then
    # No worker of this copy: a node id left on the port goes too, unless another start's worker is there now.
    [ ! -f "$DEVAPPS/winworker-$port.node" ] || with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do forget "$port"
    return 0
  fi
  result="$(with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do stop "$port" copy-mark forget-node)"
  code=$?
  if [ "$code" -eq "$BUSY" ]; then
    echo "the disposable Windows worker for the copy on port $port could not be stopped: another start or stop of that worker is running; run worker-stop --port $port"
    return 0
  fi
  winworker_available || result=
  case "$result" in
    *'"status":"left"'*) echo "left the disposable Windows worker on port $port running: it is another start's now" ;;
    *'"status":"none"'*) echo "the disposable Windows worker for the copy on port $port was already gone" ;;
    *'"processGone":true'*'"folderGone":true'*) echo "stopped the disposable Windows worker for the copy on port $port" ;;
    *) echo "the disposable Windows worker for the copy on port $port could not be confirmed stopped (the next start here tries again): ${result:-there is no Windows side to reach here just now}" ;;
  esac
}

# ---- Remote checks for a disposable Windows worker (dev-app.js worker-start --remote-checks) -----------------------------
# A job on the PC's Windows side sends a full test run to the PC's Linux space over ssh, which needs a config naming the
# space and a key Windows can use. The Windows user's own profile has neither, and a queue worker may not write it, so the
# worker gets both of its own: a key pair made here for this worker alone, its public half added to the `checks` user's
# authorized_keys (tagged, restricted to this computer's own addresses) and removed again by every route that stops the
# worker. The Windows user could already run anything as `checks` through wsl.exe, so this opens no new reach. The private
# half goes to Windows only through the environment (as the pairing token does) and is never written here.
WINWORKER_SSHD_DIR="${AIO_SSHD_DIR:-/etc/ssh}"
WINWORKER_AUTHORIZED_KEYS="${AIO_WINWORKER_AUTHORIZED_KEYS:-$HOME/.ssh/authorized_keys}"
WINWORKER_KEY_TAG='aio-lt-winworker-'

# devapp-authkeys add <line> | remove <tag or tag prefix>, always run under the keys lock (winworker_keys). A key line
# ends with its tag, so remove drops every line whose last field starts with the given text, and nothing else.
cmd_devapp_authkeys() {
  local action="${1:-}" file="$WINWORKER_AUTHORIZED_KEYS" keep code
  case "$action" in
    add)
      mkdir -p "$(dirname "$file")" && [ -f "$file" ] || { install -d -m 700 "$(dirname "$file")" && install -m 600 /dev/null "$file"; } || return 1
      # A file that does not end in a newline would swallow the line.
      [ ! -s "$file" ] || [ -z "$(tail -c 1 "$file")" ] || printf '\n' >> "$file"
      printf '%s\n' "${2:-}" >> "$file"
      ;;
    remove)
      [ -n "${2:-}" ] || return 1
      [ -f "$file" ] || return 0
      # Every login to this computer depends on this file, so it is left alone when it holds no such key, and otherwise
      # replaced in one step: written over in place, a second removal or a full disk could leave it empty. The copy starts
      # as a copy of the file, so its mode stays.
      keep="$(mktemp "$file.XXXXXX")" || return 1
      cp -p "$file" "$keep" && awk -v t="$2" 'substr($NF, 1, length(t)) != t' "$file" > "$keep" \
        && { cmp -s "$keep" "$file" || mv -f -- "$keep" "$file"; }
      code=$?
      rm -f -- "$keep"
      return "$code"
      ;;
    *) return 2 ;;
  esac
}

winworker_keys() {
  local try code
  mkdir -p "$DEVAPPS"
  for try in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    with_lock "$DEVAPPS/authkeys.lock" bash "$SELF" devapp-authkeys "$@"
    code=$?
    [ "$code" -ne "$BUSY" ] && return "$code"
    sleep 0.25
  done
  return "$BUSY"
}

# Gives back every key made for this port's worker. Safe with none.
winworker_forget_keys() {
  winworker_keys remove "$WINWORKER_KEY_TAG$1-" || echo "the remote-checks key of the worker for port $1 could not be removed from $WINWORKER_AUTHORIZED_KEYS: remove the line ending $WINWORKER_KEY_TAG$1-"
}

# Makes the key, authorizes it and exports what the Windows side needs (WINWORKER_CHECKS_TAG says which line is this
# start's). On a refusal, WINWORKER_CHECKS_WHY says why, in plain words, and nothing is left authorized.
winworker_checks_prepare() {
  local port="$1" host_key sshd_port user work key_b64 public tag
  WINWORKER_CHECKS_TAG=
  WINWORKER_CHECKS_WHY=
  host_key="$(awk 'NR == 1 { print $1 " " $2 }' "$WINWORKER_SSHD_DIR/ssh_host_ed25519_key.pub" 2>/dev/null)"
  printf '%s' "$host_key" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]{1,200}$' \
    || { WINWORKER_CHECKS_WHY='this Linux space has no ed25519 ssh host key to pin, so it is not set up as a test machine'; return 1; }
  sshd_port="$(awk '$1 == "Port" { print $2; exit }' "$WINWORKER_SSHD_DIR/sshd_config.d/10-harness-checks.conf" 2>/dev/null)"
  case "$sshd_port" in '' | *[!0-9]*) WINWORKER_CHECKS_WHY='this Linux space has no test-machine ssh port (setup-linux.sh has not been run here)'; return 1 ;; esac
  [ "$sshd_port" -ge 1 ] && [ "$sshd_port" -le 65535 ] || { WINWORKER_CHECKS_WHY='the test-machine ssh port of this Linux space is not a port number'; return 1; }
  user="$(id -un)"
  printf '%s' "$user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$' || { WINWORKER_CHECKS_WHY='the user of this Linux space is not a plain name'; return 1; }
  command -v ssh-keygen >/dev/null 2>&1 || { WINWORKER_CHECKS_WHY='ssh-keygen is not installed in this Linux space'; return 1; }
  mkdir -p "$DEVAPPS"
  work="$(mktemp -d "$DEVAPPS/winkey.XXXXXX")" || { WINWORKER_CHECKS_WHY='a place for the worker key could not be made'; return 1; }
  if ! ssh-keygen -q -t ed25519 -N '' -C '' -f "$work/key" >/dev/null 2>&1; then
    rm -rf -- "$work"
    WINWORKER_CHECKS_WHY='the worker key could not be made'
    return 1
  fi
  key_b64="$(base64 < "$work/key" | tr -d '\n')"
  public="$(awk 'NR == 1 { print $1 " " $2 }' "$work/key.pub")"
  rm -rf -- "$work"
  tag="$WINWORKER_KEY_TAG$port-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
  if ! winworker_keys add "restrict,from=\"127.0.0.1,172.16.0.0/12\" $public $tag"; then
    winworker_keys remove "$tag" >/dev/null 2>&1
    WINWORKER_CHECKS_WHY="the worker key could not be added to $WINWORKER_AUTHORIZED_KEYS"
    return 1
  fi
  WINWORKER_CHECKS_TAG="$tag"
  export AIO_WORKER_CHECKS_KEY="$key_b64" AIO_WORKER_CHECKS_HOSTKEY="$host_key" AIO_WORKER_CHECKS_USER="$user" AIO_WORKER_CHECKS_PORT="$sshd_port"
  export WSLENV="AIO_WORKER_CHECKS_KEY:AIO_WORKER_CHECKS_HOSTKEY:AIO_WORKER_CHECKS_USER:AIO_WORKER_CHECKS_PORT${WSLENV:+:$WSLENV}"
}

# Which start a worker mark names: the 32 hex digits in field <field> of <file>, `unclaimed` for a mark written before
# starts had ids (it names no start), or nothing when there is no such mark.
winworker_mark_owner() {
  local owner
  [ -f "$1" ] || return 0
  owner="$(awk -v f="$2" 'NR == 1 { print $f }' "$1" 2>/dev/null)"
  printf '%s' "$owner" | grep -Eq '^[0-9a-f]{32}$' || owner=unclaimed
  printf '%s' "$owner"
}

# Puts <file> back as it was: <content> when it was there (<had> is 1), otherwise no file.
winworker_put_back() {
  if [ "$2" = 1 ]; then printf '%s\n' "$3" > "$1"; else rm -f -- "$1"; fi
}

# devapp-worker-do <action> <port> [worker id|unclaimed|copy-mark|expired-remote|-] [start: coordinator port [tailnet address] | stop: forget-node]: the
# part of start, stop, hold and resume that runs under the worker's lock. Every mark of the port's worker is written and
# removed here, under that lock, so a start or stop can never act on marks another one made while it waited:
#   winworker-<port>.worker   the id of the start whose worker is on the port (the caller's, see devapp-worker-start);
#   <copy folder>/winworker   "<coordinator port> <id>", for a copy here, so the copy's stop takes its worker down;
#   winworker-<port>.remote   "<made at> <tailnet address> <id>", for a copy elsewhere, so the tidy removes it in time;
#   winworker-<port>.node     the worker's node id, kept past its folder (removed with the worker): a start that was cut off
#                             after the worker signed in is cleaned up here with nobody listening, and a later stop must
#                             still say which node the copy has to revoke.
# A start writes its id and its copy's mark before Windows is asked to start anything: from then on whatever is on the port
# is that start's (winworker_ps start joins or replaces any worker there). Its remote-checks key is made first, as that
# touches nothing on Windows. A start refused before it reached the worker on the port puts both marks back as they were,
# so a stop naming the refused start never stops a worker that is still another start's. Such a refusal is a failed answer
# without processGone: a Windows side that went through its clean-up says processGone, and one that gave no answer says it
# as null, as either may have replaced the worker.
# A stop given an id stops only while winworker-<port>.worker names it, and `unclaimed` (a mark from before ids) only while
# no start is recorded: otherwise it is left alone ("left", with that start's id as `worker`, so the caller can tell which of
# its starts it is) or there is no worker of that start here ("none", naming the saved node id, while there is one, and what
# goes with it, as a stop through Windows would), and the only marks it removes are its own, as the worker they describe has
# gone. A stop that goes ahead gives back every remote-checks key of the port and, once the worker is confirmed gone, every
# mark of the port (all describe that worker); with forget-node the node id too (and with "none").
# The automatic clean-ups name no id of their own: they name the mark that records it, read here under the lock, so a mark
# another start or stop changed while they waited is what they act on. `copy-mark` is the copy's mark (the copy's stop): with
# none, nothing is stopped ("none"; with forget-node the node id goes only while no start is recorded). `expired-remote` is
# the tidy's marker: with none, or one not yet past the standard limit, nothing is stopped or removed.
# A copy's stop (copy-mark) that could not confirm the worker gone leaves winworker-<port>.remote "<a lifetime ago> copy-stopped
# <id>", as the copy's mark goes with its folder: the next tidy here (expired-remote) tries that start's worker again. Without
# PowerShell such a stop asks Windows nothing and fails.
# devapp-worker-do forget <port>: removes the node id when no start is recorded on the port, so a later copy never inherits it.
# The records below go with the node id, as they describe that copy's workers.
# An answer (a stop's, or a failed start's, which stops what it made) that found the real workers' browser registrations
# changed leaves winworker-<port>.relay-changed, naming the node a later stop of the port reports: the record they were
# compared with went with the folder, so a later stop can only say "unknown" (null), and says "changed" instead while that
# file names the same node (a later worker on the port is never blamed for it). It goes once a stop's answer saying so has
# reached the caller (winworker_relay_told), or with the node id when the copy is gone.
# The node of an earlier worker that a start ended to make its own is the caller's to revoke, and once that worker's folder is
# gone only these files know it. winworker-<port>.replaced lists every such node (one a line) from the answer naming it until the
# copy goes, and every start's and stop's answer names them all (replacedNodeIds, less the node the answer is about): an answer
# written here can still be lost on its way to the caller, so nothing here can tell that the caller heard it, and revoking a node
# again changes nothing.
# A start cut off before it could answer (its own bound, a dropped connection, or this script killed) never names it, and
# Windows keeps a node only in its worker's folder, which goes when a later start or stop ends that worker. So a start first
# leaves winworker-<port>.starting holding the node saved before it and then the node its own worker will register as, chosen
# here (Windows is given it), one a line, before Windows is asked anything. A mark already there is an earlier start's that
# nobody has read yet, and stays: this start adds the node saved now and its own, and the mark holds every node not accounted
# for. The mark goes only once everything an answer says is written down (Windows answered the start, or a stop read the mark),
# so this script ended at any point leaves it for the next stop. A stop that reads it, or a start that answered after an earlier
# start's mark, lists each of its nodes other than the one the worker there now has and (for a start) its own, which the answer
# accounts for (a node already revoked, or one that never registered, is only revoked to no effect). A stop that Windows names
# no node for takes the newest node of the mark as the one it is about, else the saved one.
cmd_devapp_worker_do() {
  local action="${1:-}" port="${2:-}" worker="${3:--}" result id file mark have dir copy_mark copy_line forget= proceed=1 tag=
  local had_mark=0 had_copy=0 previous= previous_copy= remote started selector relay replaced starting prior inherited= settle= fresh=
  file="$DEVAPPS/winworker-$port.node"
  relay="$DEVAPPS/winworker-$port.relay-changed"
  replaced="$DEVAPPS/winworker-$port.replaced"
  starting="$DEVAPPS/winworker-$port.starting"
  mark="$DEVAPPS/winworker-$port.worker"
  dir="$(devapp_dir "$port")"
  [ "$worker" != - ] || worker=
  have="$(cat "$mark" 2>/dev/null)"
  if [ "$action" = forget ]; then
    [ -n "$have" ] || rm -f -- "$file" "$relay" "$replaced" "$starting"
    return 0
  fi
  if [ "$action" = stop ]; then
    [ "${4:-}" != forget-node ] || forget=1
    selector="$worker"
    case "$worker" in
      copy-mark)
        if [ ! -f "$dir/winworker" ]; then
          [ -z "$forget" ] || [ -n "$have" ] || rm -f -- "$file" "$relay" "$replaced" "$starting"
          devapp_result none 'there is no worker of that copy here'
          return 0
        fi
        worker="$(winworker_mark_owner "$dir/winworker" 2)" ;;
      expired-remote)
        remote="$DEVAPPS/winworker-$port.remote"
        [ -f "$remote" ] || { devapp_result none 'there is no worker for a copy elsewhere on that port'; return 0; }
        started="$(awk 'NR == 1 { print $1 }' "$remote" 2>/dev/null)"
        case "$started" in '' | *[!0-9]*) started=0 ;; esac
        [ $(($(date +%s) - 10#$started)) -ge "$DEVAPP_LIFETIME_SECONDS" ] \
          || { devapp_result kept 'that worker is not past its standard limit yet'; return 0; }
        worker="$(winworker_mark_owner "$remote" 3)" ;;
    esac
    case "$worker" in
      '') ;;
      unclaimed) [ -z "$have" ] || proceed=0 ;;
      *) [ "$have" = "$worker" ] || proceed=0 ;;
    esac
    if [ "$proceed" = 0 ]; then
      # The worker these marks describe is no longer on the port.
      [ "$(winworker_mark_owner "$dir/winworker" 2)" != "$worker" ] || rm -f -- "$dir/winworker"
      [ "$(winworker_mark_owner "$DEVAPPS/winworker-$port.remote" 3)" != "$worker" ] || rm -f -- "$DEVAPPS/winworker-$port.remote"
      if printf '%s' "$have" | grep -Eq '^[0-9a-f]{32}$'; then
        printf '%s{"status":"left","reason":"the worker on that port is another start'"'"'s, so it was left alone","worker":"%s"}\n' "$RESULT_PREFIX" "$have"
      elif [ -n "$have" ]; then devapp_result left 'the worker on that port is another start'"'"'s, so it was left alone'
      elif [ -n "$forget" ]; then
        rm -f -- "$file" "$relay" "$replaced" "$starting"
        devapp_result none 'there is no worker of that start here'
      else
        # An earlier stop confirmed that start's worker gone (its marks go only then), and its node, the earlier workers'
        # nodes and a "registrations changed" verdict may still be the caller's to act on, so the answer names them again.
        id="$(winworker_saved_node "$file")"
        if [ -n "$id" ]; then
          printf '%s{"status":"none","reason":"there is no worker of that start here","nodeId":"%s"%s%s}\n' "$RESULT_PREFIX" "$id" \
            "$([ "$(cat "$relay" 2>/dev/null)" != "$id" ] || printf ',"installedRelayUnchanged":false')" "$(winworker_replaced_json "$replaced" "$id")"
        else
          devapp_result none 'there is no worker of that start here'
        fi
      fi
      return 0
    fi
  fi
  if [ "$action" = start ]; then
    if [ -n "${AIO_WORKER_CHECKS:-}" ]; then
      winworker_checks_prepare "$port" || { devapp_result failed "$WINWORKER_CHECKS_WHY"; return 0; }
      tag="$WINWORKER_CHECKS_TAG"
    fi
    if [ -n "${5:-}" ]; then
      copy_mark="$DEVAPPS/winworker-$port.remote"
      copy_line="$(date +%s) $5 $worker"
    else
      # Checked again here: a copy that went while this start waited for the lock must get no worker.
      if ! { devapp_alive "$dir" && [ "$(devapp_state "$dir")" = ready ]; }; then
        [ -z "$tag" ] || winworker_keys remove "$tag"
        devapp_result failed 'there is no running Harness copy on that debugging port here'
        return 0
      fi
      copy_mark="$dir/winworker"
      copy_line="${4:-} $worker"
    fi
    [ ! -e "$mark" ] || { had_mark=1; previous="$have"; }
    [ ! -e "$copy_mark" ] || { had_copy=1; previous_copy="$(cat "$copy_mark" 2>/dev/null)"; }
    if ! { printf '%s\n' "$worker" > "$mark" && printf '%s\n' "$copy_line" > "$copy_mark"; } 2>/dev/null; then
      winworker_put_back "$mark" "$had_mark" "$previous"
      winworker_put_back "$copy_mark" "$had_copy" "$previous_copy" 2>/dev/null
      [ -z "$tag" ] || winworker_keys remove "$tag"
      devapp_result failed 'the worker could not be recorded'
      return 0
    fi
    if [ -f "$starting" ]; then
      inherited=1
      winworker_replaced_add "$starting" "$(winworker_saved_node "$file")"
    else
      winworker_saved_node "$file" > "$starting"
    fi
    # The node a new worker of this start registers as is written down before Windows is asked: an earlier worker's folder,
    # the only other place a node is kept, goes when a later start or stop ends that worker.
    fresh="$(winworker_new_node_id)"
    winworker_replaced_add "$starting" "$fresh"
    if ! grep -qxF -- "$fresh" "$starting" 2>/dev/null; then
      winworker_put_back "$mark" "$had_mark" "$previous"
      winworker_put_back "$copy_mark" "$had_copy" "$previous_copy" 2>/dev/null
      [ -z "$tag" ] || winworker_keys remove "$tag"
      devapp_result failed 'the node of the new worker could not be written down'
      return 0
    fi
    result="$(winworker_ps start "$port" "${4:-0}" "${5:-none}" "$fresh")"
  elif [ "$action" = stop ] && ! winworker_available; then
    result="$(devapp_result failed 'there is no Windows side to reach here just now')"
  else
    result="$(winworker_ps "$action" "$port")"
  fi
  case "$action" in
    # The key made for this start stays only when a worker that holds it came up; a failed start or one that joined a worker
    # already running (which keeps its own key) gives it back.
    start)
      [ -z "$tag" ] || case "$result" in *'"status":"ready","joined":false'*) ;; *) winworker_keys remove "$tag" ;; esac
      case "$result" in
        *'"status":"ready"'* | *'"status":"failed"'*'"processGone"'*) ;;
        *)
          winworker_put_back "$mark" "$had_mark" "$previous"
          winworker_put_back "$copy_mark" "$had_copy" "$previous_copy" 2>/dev/null ;;
      esac ;;
    stop)
      winworker_forget_keys "$port"
      case "$result" in
        *'"processGone":true'*'"folderGone":true'*) rm -f -- "$mark" "$dir/winworker" "$DEVAPPS/winworker-$port.remote" ;;
        *) [ "$selector" != copy-mark ] \
             || printf '%s copy-stopped %s\n' "$(($(date +%s) - DEVAPP_LIFETIME_SECONDS))" "$worker" > "$DEVAPPS/winworker-$port.remote" ;;
      esac ;;
  esac
  id="$(printf '%s' "$result" | sed -n 's/.*"nodeId":"\([0-9a-fA-F-]*\)".*/\1/p')"
  if [ -z "$id" ] && [ "$action" = stop ]; then
    # A stop that found no node names the newest one written down: that of a start nobody heard (its worker may have
    # registered before this stop or an earlier one ended it), else the saved one. It is saved, as the start mark goes below.
    id="$(winworker_saved_nodes "$starting" | tail -n 1)"
    [ -n "$id" ] || id="$(winworker_saved_node "$file")"
    [ -z "$id" ] || result="$(printf '%s' "$result" | sed "s/\"nodeId\":null/\"nodeId\":\"$id\"/")"
  fi
  [ -z "$id" ] || printf '%s\n' "$id" > "$file"
  # The node the answer is about: the answer's own, else the saved one.
  [ -n "$id" ] || id="$(cat "$file" 2>/dev/null)"
  # Read into a variable first: macOS bash 3.2 brace-expands `{1,64}` inside a quoted command substitution used as an argument.
  prior="$(printf '%s' "$result" | sed -nE 's/.*"replacedNodeId":"([0-9a-fA-F-]{1,64})".*/\1/p')"
  winworker_replaced_add "$replaced" "$prior"
  # Only an answer of the Windows script after it may have ended the earlier worker (ready, or failed with what it removed) says
  # what was replaced; with no answer, the next stop still needs the mark. It goes last, once all the answer says is written down.
  case "$action" in
    stop) [ ! -f "$starting" ] || settle=1 ;;
    start) case "$result" in *'"status":"ready"'* | *'"processGone":true'* | *'"processGone":false'*) settle=1 ;; esac ;;
  esac
  if [ -n "$settle" ]; then
    if [ "$action" = stop ] || [ -n "$inherited" ]; then
      # A start's own node is left out: Windows answered, so the answer says whether a worker registered as it.
      for prior in $(winworker_saved_nodes "$starting"); do
        [ "$prior" = "$id" ] || [ "$prior" = "$fresh" ] || winworker_replaced_add "$replaced" "$prior"
      done
    fi
    rm -f -- "$starting"
  fi
  case "$action:$result" in start:*'}' | stop:*'}') result="${result%\}}$(winworker_replaced_json "$replaced" "$id")}" ;; esac
  case "$result" in
    *'"installedRelayUnchanged":false'*) printf '%s\n' "$id" > "$relay" ;;
    *'"installedRelayUnchanged":null'*)
      if [ "$action" = stop ] && [ -f "$relay" ] && [ "$(cat "$relay")" = "$id" ]; then
        result="$(printf '%s' "$result" | sed 's/"installedRelayUnchanged":null/"installedRelayUnchanged":false/')"
      fi ;;
  esac
  if [ -n "$forget" ]; then
    case "$result" in *'"processGone":true'*'"folderGone":true'*) rm -f -- "$file" "$relay" "$replaced" "$starting" ;; esac
  fi
  # A start's answer goes straight to the caller; the other actions' answers are passed on by whoever ran them (devapp-worker-stop tells the caller).
  if [ "$action" = start ]; then winworker_relay_told "$port" "$result"; else printf '%s\n' "$result"; fi
}

# Prints a stop's answer to the caller, and only once that has worked drops the saved "registrations changed" verdict the
# answer carries: a caller that has gone (the write fails, or ends this script) never heard it, so the next stop says it again.
# The earlier worker's node an answer names is not dropped here (winworker-<port>.replaced, cmd_devapp_worker_do).
winworker_relay_told() {
  local port="$1" result="$2"
  printf '%s\n' "$result" || return 0
  case "$result" in *'"installedRelayUnchanged":false'*) rm -f -- "$DEVAPPS/winworker-$port.relay-changed" ;; esac
}

# The node id saved in a file beside the lock: its first line when that is a node id, else nothing.
winworker_saved_node() {
  sed -n '1s/^\([0-9a-fA-F-]\{1,64\}\)$/\1/p' "$1" 2>/dev/null
}

# A new random node id, in the form of a version 4 UUID (the form the copy's revoke accepts).
winworker_new_node_id() {
  local hex
  hex="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  printf '%s-%s-4%s-%x%s-%s\n' "${hex:0:8}" "${hex:8:4}" "${hex:13:3}" $(( (16#${hex:16:1} & 3) | 8 )) "${hex:17:3}" "${hex:20:12}"
}

# Every node id a file beside the lock lists, one a line (lines that are not node ids are left out).
winworker_saved_nodes() {
  sed -n '/^[0-9a-fA-F-]\{1,64\}$/p' "$1" 2>/dev/null
}

# winworker_replaced_add <file> <node id>: adds the node to the list of earlier workers' nodes (winworker-<port>.replaced) unless
# it is there already; nothing for an empty id.
winworker_replaced_add() {
  [ -n "$2" ] || return 0
  grep -qxF -- "$2" "$1" 2>/dev/null || printf '%s\n' "$2" >> "$1"
}

# winworker_replaced_json <file> <node id>: `,"replacedNodeIds":[...]` naming every node the list holds other than the one given
# (the node the answer is about), or nothing when there is none.
winworker_replaced_json() {
  local list
  list="$(awk -v current="$2" '/^[0-9a-fA-F-]+$/ && length($0) <= 64 && $0 != current && !seen[$0]++ { printf "%s\"%s\"", (n++ ? "," : ""), $0 }' "$1" 2>/dev/null)"
  [ -z "$list" ] || printf ',"replacedNodeIds":[%s]' "$list"
}

# devapp-worker-start <port> <coordinator port> <worker id> [codex sign-in account|-] [tailnet address] [stand-in seconds|-] [linux-space|-] [tls|-] [test-browser|-] [checkout-program|-], with the pairing token on stdin
# (one line). The worker id (32 hex digits, made by the caller for this start) names the worker this start makes or joins, so
# a later stop that names it stops this one and no newer start's (see devapp-worker-do). Without an address the copy on <port> must be running here and the coordinator is always this computer's own
# (the installed Harness's port is refused). With one, the copy runs on another computer (a Mac, which has the AI tools the
# PC lacks) and the worker joins its coordinator at that computer's Tailscale address: nothing about the copy is checked
# here, and the worker is marked in winworker-<port>.remote so the tidy of a later start removes it after the copy's
# standard limit even when nothing stops it sooner. The optional account (a plain email address, `-` for none) becomes the
# worker's own Codex sign-in policy; it is no secret. With stand-in seconds (a whole number from 1 to 3600) a second stdin
# line carries the stand-in Claude script, base64 on one line: the worker gets a `claude` of its own that answers as signed
# in and takes that long over each turn (scripts/remote-checks/claude-limit-stand-in.js). A third line carries the gzipped
# worker program (dist/worker-agent/index.js) built from the caller's checkout, base64 on one line: a stand-in worker runs
# that, because the installed worker program on this computer may predate the code that keeps it off the real sign-ins.
# A last argument `linux-space` (dev-app.js worker-start --remote-checks) gives that worker its own test-machine config
# naming this PC's Linux space, and a key only it holds (winworker_checks_prepare), so test runs from its jobs go there.
# A 10th argument `checkout-program` (dev-app.js worker-start --checkout-program) runs the caller's worker program (that same
# program line) with this computer's own AI tool sign-ins, as a plain worker has them; it goes with no stand-in, test browser or
# Codex account.
# An 8th argument `tls` (dev-app.js worker-start --tls; needs the tailnet address) adds a last stdin line, the public certificate
# of the copy's own authority: the worker joins at wss://<address>:<coordinator port> and trusts only that, in its own folder.
# A 9th argument `test-browser` (dev-app.js worker-start --test-browser) gives the worker its own Chrome for Testing and a private
# copy of the browser extension that connects to a native host name of this fixture only (removed with it). Like a stand-in worker
# it runs the worker program built from the caller's checkout: the gzipped, base64 program is the line after the stand-in's (or the
# first one after the token when there is no stand-in). The extension comes from that checkout too, never from the installed worker:
# the next line is its folder as a gzipped tar, base64 on one line, holding only plain files and folders, manifest.json at the top.
cmd_devapp_worker_start() {
  local port="${1:-}" coordinator="${2:-}" worker="${3:-}" identity="${4:-}" tailnet="${5:-}" standin_seconds="${6:-}" checks="${7:-}" tls="${8:-}" browser="${9:-}" checkout="${10:-}" token standin bundle extension ca bundle_file extension_file dir code
  printf '%s' "$worker" | grep -Eq '^[0-9a-f]{32}$' || { echo 'remote-run.sh: the worker id must be 32 hex digits' >&2; exit 4; }
  [ "$identity" != - ] || identity=
  [ "$tailnet" != - ] || tailnet=
  [ "$standin_seconds" != - ] || standin_seconds=
  [ "$checks" != - ] || checks=
  [ "$tls" != - ] || tls=
  [ "$browser" != - ] || browser=
  [ "$checkout" != - ] || checkout=
  case "$checks" in '' | linux-space) ;; *) echo 'remote-run.sh: the remote checks option is linux-space, or - for none' >&2; exit 4 ;; esac
  case "$tls" in '' | tls) ;; *) echo 'remote-run.sh: the verified link option is tls, or - for none' >&2; exit 4 ;; esac
  case "$browser" in '' | test-browser) ;; *) echo 'remote-run.sh: the test browser option is test-browser, or - for none' >&2; exit 4 ;; esac
  case "$checkout" in '' | checkout-program) ;; *) echo 'remote-run.sh: the checkout program option is checkout-program, or - for none' >&2; exit 4 ;; esac
  [ -z "$checkout" ] || [ -z "$standin_seconds$browser$identity" ] \
    || { echo 'remote-run.sh: a checkout program worker uses this computer'\''s own sign-ins, so it takes no stand-in, test browser or Codex account' >&2; exit 4; }
  [ -z "$tls" ] || [ -n "$tailnet" ] || { echo 'remote-run.sh: a verified link is only for a copy on another computer (give its Tailscale address)' >&2; exit 4; }
  { devapp_port_ok "$port" && devapp_port_ok "$coordinator"; } || { echo 'remote-run.sh: the ports must be numbers from 1024 to 65535' >&2; exit 4; }
  [ "$coordinator" != "$WINWORKER_PRODUCTION_COORDINATOR_PORT" ] || { echo "remote-run.sh: port $WINWORKER_PRODUCTION_COORDINATOR_PORT is the installed Harness's own" >&2; exit 4; }
  if [ -n "$identity" ]; then
    printf '%s' "$identity" | grep -Eq '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,250}\.[A-Za-z]{2,24}$' \
      || { echo 'remote-run.sh: the Codex sign-in account must be one plain email address' >&2; exit 4; }
  fi
  if [ -n "$tailnet" ]; then
    is_tailnet_address "$tailnet" || { echo 'remote-run.sh: the coordinator address must be a Tailscale address (100.64.0.0/10)' >&2; exit 4; }
  fi
  IFS= read -r token
  case "$token" in '' | *[[:space:][:cntrl:]]*) echo 'remote-run.sh: the pairing token must be one word' >&2; exit 4 ;; esac
  [ "${#token}" -le 4096 ] || { echo 'remote-run.sh: the pairing token is too long' >&2; exit 4; }
  standin=
  bundle=
  if [ -n "$standin_seconds" ]; then
    case "$standin_seconds" in [1-9] | [1-9][0-9] | [1-9][0-9][0-9] | [1-9][0-9][0-9][0-9]) ;; *) echo 'remote-run.sh: the stand-in work time must be a whole number of seconds from 1 to 3600' >&2; exit 4 ;; esac
    [ "$standin_seconds" -le 3600 ] || { echo 'remote-run.sh: the stand-in work time must be a whole number of seconds from 1 to 3600' >&2; exit 4; }
    IFS= read -r standin
    case "$standin" in '' | *[!A-Za-z0-9+/=]*) echo 'remote-run.sh: the stand-in Claude must be one line of base64' >&2; exit 4 ;; esac
    [ "${#standin}" -le 200000 ] || { echo 'remote-run.sh: the stand-in Claude is too long' >&2; exit 4; }
  fi
  if [ -n "$standin_seconds" ] || [ -n "$browser" ] || [ -n "$checkout" ]; then
    IFS= read -r bundle
    case "$bundle" in '' | *[!A-Za-z0-9+/=]*) echo 'remote-run.sh: the worker program must be one line of base64' >&2; exit 4 ;; esac
    [ "${#bundle}" -le 16000000 ] || { echo 'remote-run.sh: the worker program is too long' >&2; exit 4; }
  fi
  extension=
  if [ -n "$browser" ]; then
    IFS= read -r extension
    case "$extension" in '' | *[!A-Za-z0-9+/=]*) echo 'remote-run.sh: the browser extension must be one line of base64' >&2; exit 4 ;; esac
    [ "${#extension}" -le 8000000 ] || { echo 'remote-run.sh: the browser extension is too long' >&2; exit 4; }
  fi
  # The last line, only with a verified link: the public certificate of the copy's own authority (base64 of one PEM certificate).
  ca=
  if [ -n "$tls" ]; then
    IFS= read -r ca
    case "$ca" in '' | *[!A-Za-z0-9+/=]*) echo 'remote-run.sh: the certificate authority must be one line of base64' >&2; exit 4 ;; esac
    [ "${#ca}" -ge 100 ] && [ "${#ca}" -le 12000 ] || { echo 'remote-run.sh: the certificate authority is not a certificate' >&2; exit 4; }
    printf '%s' "$ca" | base64 -d 2>/dev/null | awk '/-----BEGIN /{n++} NR == 1 && $0 != "-----BEGIN CERTIFICATE-----" {bad=1} END{exit (n == 1 && !bad) ? 0 : 1}' \
      || { echo 'remote-run.sh: the certificate authority must be exactly one certificate' >&2; exit 4; }
  fi
  dir="$(devapp_dir "$port")"
  if [ -f "$dir/queue-owner" ]; then
    devapp_result failed 'a queue copy cannot start a disposable Windows worker'
    return 0
  fi
  if [ -z "$tailnet" ] && ! { devapp_alive "$dir" && [ "$(devapp_state "$dir")" = ready ]; }; then
    devapp_result failed 'there is no running Harness copy on that debugging port here'
    return 0
  fi
  winworker_available || { devapp_result failed 'this computer has no Windows side to run a worker on'; return 0; }
  # A copy in this Linux space must already listen on the port. The setting saved in a running copy starts nothing, and
  # a running server asked to start on another port says it did but stays on its old one; Windows could then only report
  # that it cannot reach the port. A copy on the Windows desktop listens on Windows, where this cannot look. A copy on
  # another computer was checked there (devapp-coordinator), and Windows tries the address itself.
  if [ -z "$tailnet" ] && [ "$(cat "$dir/mode" 2>/dev/null)" != windows ] && ! port_listens_here "$coordinator"; then
    devapp_result failed "nothing listens on port $coordinator here: save the copy's remote nodes port and turn the server on, then restart the copy (stop and start it with the same data folder)"
    return 0
  fi
  mkdir -p "$DEVAPPS"
  # The copy's mark (or, for a copy elsewhere, the tidy's marker) is written under the worker's lock just before Windows is
  # asked anything (devapp-worker-do), so a start cut off part-way is still cleaned up when the copy stops or the tidy finds
  # it past its time, and no other start or stop can remove it in between. A retry mark an earlier copy's unconfirmed stop
  # left on this port names that copy's start, so the tidy never stops this start's worker for it.
  # The worker program is a file, not an environment variable: Windows limits one to 32,767 characters.
  bundle_file=
  if [ -n "$bundle" ]; then
    bundle_file="$(mktemp "$DEVAPPS/winworker-$port.bundle.XXXXXX")" || { devapp_result failed 'the worker program could not be put on this computer'; return 0; }
    if ! { printf '%s' "$bundle" | base64 -d > "$bundle_file" && gzip -t "$bundle_file"; } 2>/dev/null; then
      rm -f -- "$bundle_file"
      devapp_result failed 'the worker program sent is not a valid gzip file'
      return 0
    fi
  fi
  extension_file=
  if [ -n "$extension" ]; then
    extension_file="$(mktemp "$DEVAPPS/winworker-$port.extension.XXXXXX")" || { rm -f -- "$bundle_file"; devapp_result failed 'the browser extension could not be put on this computer'; return 0; }
    if ! { printf '%s' "$extension" | base64 -d > "$extension_file" && winworker_extension_ok "$extension_file"; } 2>/dev/null; then
      rm -f -- "$extension_file" "$bundle_file"
      devapp_result failed 'the browser extension sent is not a gzipped tar of plain files and folders with manifest.json at its top'
      return 0
    fi
  fi
  export AIO_WORKER_EXTENSION_FILE="$extension_file"
  export AIO_WORKER_BUNDLE_FILE="$bundle_file"
  export AIO_WORKER_TOKEN="$token"
  export AIO_WORKER_CODEX_IDENTITY="$identity"
  export AIO_WORKER_CLAUDE_STAND_IN="$standin"
  export AIO_WORKER_CLAUDE_STAND_IN_SECONDS="$standin_seconds"
  # Set (or emptied, so nothing ambient can turn it on) for the start under the lock, which makes the worker's key.
  export AIO_WORKER_CHECKS="$checks"
  # Emptied when there is none, so nothing ambient can turn a verified link on or give the worker another authority.
  export AIO_WORKER_TLS_CA="$ca"
  # `1` for a worker with a test browser, emptied otherwise so nothing ambient can give one to a worker that did not ask.
  export AIO_WORKER_TEST_BROWSER="${browser:+1}"
  # `1` for a worker that runs the caller's program on this computer's own sign-ins, emptied otherwise.
  export AIO_WORKER_CHECKOUT_PROGRAM="${checkout:+1}"
  # Fetching Chrome for Testing takes longer than the rest of a start put together.
  [ -z "$browser" ] || WINWORKER_START_SECONDS="${AIO_WINWORKER_START_SECONDS:-420}"
  export WSLENV="AIO_WORKER_TOKEN:AIO_WORKER_CODEX_IDENTITY:AIO_WORKER_CLAUDE_STAND_IN:AIO_WORKER_CLAUDE_STAND_IN_SECONDS:AIO_WORKER_CHECKOUT_PROGRAM:AIO_WORKER_TLS_CA:AIO_WORKER_TEST_BROWSER${WSLENV:+:$WSLENV}"
  unset token bundle extension ca
  winworker_start_guarded "$port" "$worker" "$coordinator" "$tailnet"
  [ -z "$bundle_file" ] || rm -f -- "$bundle_file"
  [ -z "$extension_file" ] || rm -f -- "$extension_file"
  return 0
}

# Whether a file is a gzipped tar of a browser extension folder that is safe to unpack anywhere: only plain files and folders,
# every name made of plain characters (none starting with a dot or a slash, so no ".." and nothing hidden or absolute), and
# manifest.json at the top. -P lists the names as stored: GNU tar would otherwise show an absolute name without its slash.
winworker_extension_ok() {
  local names
  gzip -t "$1" || return 1
  names="$(tar -tPzf "$1")" || return 1
  [ -n "$names" ] || return 1
  ! printf '%s\n' "$names" | grep -Ev '^(\./)?([A-Za-z0-9_][A-Za-z0-9._-]*/)*[A-Za-z0-9_][A-Za-z0-9._-]*/?$' >/dev/null || return 1
  printf '%s\n' "$names" | grep -Ex '(\./)?manifest\.json' >/dev/null || return 1
  ! tar -tvPzf "$1" | cut -c1 | grep -v '^[-d]$' >/dev/null
}

# Ends a process and what it started (the lock helper starts the real command as its child on Linux), so the lock is
# released and nothing carries on after the clean-up has run.
winworker_kill_tree() {
  local pid="$1" kid kids
  # The parent first, frozen so it can start nothing more and cannot print an answer of its own when its child dies.
  kill -STOP "$pid" 2>/dev/null
  kids="$(pgrep -P "$pid" 2>/dev/null)"
  kill "$pid" 2>/dev/null
  kill -CONT "$pid" 2>/dev/null
  for kid in $kids; do winworker_kill_tree "$kid"; done
  return 0
}

# Runs the start under the lock with its clean-up attached. A start that is cut off (the connection ends, or this
# script is told to stop) or runs past its bound is undone here, not left for the copy's own stop hours later: the
# worker process and folder are removed under the same lock and the mark is dropped once that is confirmed.
winworker_start_guarded() {
  local port="$1" worker="$2" coordinator="$3" tailnet="${4:-}" child watchdog code cut=0 result
  trap 'cut=1; winworker_kill_tree "$child"' HUP INT TERM PIPE
  with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do start "$port" "$worker" "$coordinator" ${tailnet:+"$tailnet"} &
  child=$!
  # The bound is met by telling this shell, so the one trap above ends the start and finishes before anything else goes on.
  ( sleep "$WINWORKER_START_SECONDS"; kill -TERM "$$" ) >/dev/null 2>&1 &
  watchdog=$!
  wait "$child"
  code=$?
  # A trapped signal ends the first wait early; wait again so the start's lock is released before the clean-up asks for it.
  while kill -0 "$child" 2>/dev/null; do wait "$child"; code=$?; done
  winworker_kill_tree "$watchdog"
  trap - HUP INT TERM PIPE
  if [ "$cut" = 1 ] || [ "$code" -ge 128 ]; then
    # Only this start's worker: one a newer start has made meanwhile is left alone, with its marks. devapp-worker-do removes
    # the marks, under the lock, once this start's worker is confirmed gone.
    result="$(with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do stop "$port" "$worker")"
    case "$result" in
      *'"status":"left"'*) devapp_result failed "the worker's start was cut off or ran too long, and the worker on that port is another start's, so it was left alone" ;;
      *) winworker_cut_answer "$port" "$result" ;;
    esac
    return 0
  fi
  [ "$code" -ne "$BUSY" ] || devapp_result busy 'another start or stop of that worker is running'
}

# The answer to a start that was cut off, from the stop that undid it: the stop's own facts go with it (the node the copy
# must revoke, and whether the real workers' browser registrations were left as they were), so the caller, which may still
# be listening, revokes the node and does not take a changed registration for a clean undo. The stop has already removed the
# marks (devapp-worker-do) if the processes and the folder are confirmed gone.
winworker_cut_answer() {
  local port="$1" result="$2" process folder node unchanged reason replaced
  process="$(printf '%s' "$result" | sed -nE 's/.*"processGone":(true|false).*/\1/p')"
  folder="$(printf '%s' "$result" | sed -nE 's/.*"folderGone":(true|false).*/\1/p')"
  node="$(printf '%s' "$result" | sed -nE 's/.*"nodeId":"([0-9a-fA-F-]{1,64})".*/"\1"/p')"
  # An earlier worker the start ended before it was cut off: the stop named it from the start's mark (cmd_devapp_worker_do).
  replaced="$(printf '%s' "$result" | sed -nE 's/.*("replacedNodeIds":\[[^]]*\]).*/,\1/p')"
  unchanged="$(printf '%s' "$result" | sed -nE 's/.*"installedRelayUnchanged":(true|false).*/\1/p')"
  if [ "$process" = true ] && [ "$folder" = true ]; then
    if [ "$unchanged" = false ]; then reason="the worker's start was cut off or ran too long, so it was removed again"
    elif [ -n "$replaced" ]; then reason="the worker's start was cut off or ran too long, so it was removed again (cleanup confirmed here; the node of the earlier worker it replaced is still the copy's to revoke)"
    else reason="the worker's start was cut off or ran too long, so it was removed again (cleanup confirmed)"; fi
  else
    # processGone or folderGone false says the rest: the caller adds that the clean-up could not be confirmed and what to run.
    reason="the worker's start was cut off or ran too long, and it could not be confirmed removed"
  fi
  winworker_relay_told "$port" "$(printf '%s{"status":"failed","reason":"%s","processGone":%s,"folderGone":%s,"nodeId":%s,"installedRelayUnchanged":%s%s}' \
    "$RESULT_PREFIX" "$reason" "${process:-false}" "${folder:-false}" "${node:-null}" "${unchanged:-null}" "$replaced")"
}

# devapp-worker-stop <port> [worker id]: stops that port's Windows worker and removes its folder. It only ever touches the fixture
# folder named for the port, so it is safe to run when nothing is there, or after the copy has gone. With a worker id it
# stops only the worker of the start that made that id, and leaves another start's alone ("left"), with its marks. The marks
# go under the worker's lock (devapp-worker-do) once the worker is confirmed gone; until then they stay, so the copy's stop
# or the tidy still tries again. Without PowerShell
# there is nothing to stop only when this computer has no mark of a worker for the port; with one, the worker may still
# be running on Windows, so the stop fails and the marks stay for the next stop or tidy here. With no mark but a saved
# node id, an earlier stop confirmed the worker gone (the marks go only then) and its node may still need revoking, so
# the answer is that stop's again, with the node id (and its "registrations changed" verdict while one is saved), as a stop
# through PowerShell would give it.
cmd_devapp_worker_stop() {
  local port="${1:-}" worker="${2:-}" dir code result id unchanged replaced
  devapp_port_ok "$port" || exit 4
  [ -z "$worker" ] || printf '%s' "$worker" | grep -Eq '^[0-9a-f]{32}$' || { echo 'remote-run.sh: the worker id must be 32 hex digits' >&2; exit 4; }
  dir="$(devapp_dir "$port")"
  if ! winworker_available; then
    id="$(sed -n '1s/^\([0-9a-fA-F-]\{1,64\}\)$/\1/p' "$DEVAPPS/winworker-$port.node" 2>/dev/null)"
    if [ -f "$DEVAPPS/winworker-$port.worker" ] || [ -f "$dir/winworker" ] || [ -f "$DEVAPPS/winworker-$port.remote" ]; then
      devapp_result failed 'PowerShell on the Windows side cannot be reached just now, so the worker made here for that port could not be stopped; its marks are kept and the next stop or tidy here tries again'
    elif [ -n "$id" ]; then
      unchanged=null
      [ "$(cat "$DEVAPPS/winworker-$port.relay-changed" 2>/dev/null)" != "$id" ] || unchanged=false
      replaced="$(winworker_replaced_json "$DEVAPPS/winworker-$port.replaced" "$id")"
      winworker_relay_told "$port" "$(printf '%s{"status":"stopped","processGone":true,"folderGone":true,"nodeId":"%s","installedRelayUnchanged":%s%s}' "$RESULT_PREFIX" "$id" "$unchanged" "$replaced")"
    elif [ -s "$DEVAPPS/winworker-$port.node" ]; then
      devapp_result failed "the saved node id of the worker for that port cannot be read, so its node may still need revoking: look in $DEVAPPS/winworker-$port.node"
    else
      devapp_result none 'this computer has no Windows side, so there is nothing to stop'
    fi
    return 0
  fi
  mkdir -p "$DEVAPPS"
  result="$(with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do stop "$port" "${worker:--}")"
  code=$?
  [ "$code" -ne "$BUSY" ] || { devapp_result busy 'another start or stop of that worker is running'; return 0; }
  winworker_relay_told "$port" "$result"
}

# devapp-worker-hold|devapp-worker-resume <port> and devapp-worker-linux-space <port> <status|off|on>: under the same lock as
# a start and a stop. None removes anything: a hold ends the worker's processes, a resume starts them again from the folder
# as the same node, and the Linux space switch changes one value of the worker's own test-machine config. Only the fixture
# folder named for the port is ever touched, so they are safe to run with nothing there (they say so).
winworker_in_place() {
  local action="$1" port="${2:-}" result code
  devapp_port_ok "$port" || exit 4
  winworker_available || { devapp_result failed 'this computer has no Windows side, so there is no worker here'; return 0; }
  mkdir -p "$DEVAPPS"
  result="$(with_lock "$DEVAPPS/winworker-$port.lock" bash "$SELF" devapp-worker-do "$action" "$port")"
  code=$?
  [ "$code" -ne "$BUSY" ] || { devapp_result busy 'another start or stop of that worker is running'; return 0; }
  printf '%s\n' "$result"
}
cmd_devapp_worker_hold() { winworker_in_place hold "$@"; }
cmd_devapp_worker_resume() { winworker_in_place resume "$@"; }
cmd_devapp_worker_linux_space() {
  case "${2:-}" in status | off | on) ;; *) echo 'remote-run.sh: the Linux space switch is status, off or on' >&2; exit 4 ;; esac
  winworker_in_place "linux-space-$2" "${1:-}"
}

# devapp-coordinator <port> <coordinator port>, asked of the computer a copy runs on when its worker is to run on another:
# this computer's own Tailscale address, and proof that the copy's coordinator accepts connections on it. The remote nodes
# server of a copy listens on 127.0.0.1 unless its host setting says otherwise, which a worker on another computer
# cannot reach; the reason names the setting to change. AIO_TAILNET_CONNECT_AS stands in for the address that is
# connected to, and is only set by the tests (nothing here can listen on a Tailscale address).
cmd_devapp_coordinator() {
  local port="${1:-}" coordinator="${2:-}" dir address
  { devapp_port_ok "$port" && devapp_port_ok "$coordinator"; } || { echo 'remote-run.sh: the ports must be numbers from 1024 to 65535' >&2; exit 4; }
  [ "$coordinator" != "$WINWORKER_PRODUCTION_COORDINATOR_PORT" ] || { echo "remote-run.sh: port $WINWORKER_PRODUCTION_COORDINATOR_PORT is the installed Harness's own" >&2; exit 4; }
  dir="$(devapp_dir "$port")"
  if ! { devapp_alive "$dir" && [ "$(devapp_state "$dir")" = ready ]; }; then
    devapp_result failed 'there is no running Harness copy on that debugging port here'
    return 0
  fi
  address="$(tailnet_address)" || { devapp_result failed 'this computer has no Tailscale address, so a worker on another computer cannot reach the copy'; return 0; }
  if ! (exec 3<>"/dev/tcp/${AIO_TAILNET_CONNECT_AS:-$address}/$coordinator") 2>/dev/null; then
    devapp_result failed "nothing listens on $address port $coordinator: save the copy's remote nodes host as $address (or 0.0.0.0) and its port, turn the server on, then restart the copy (stop and start it with the same data folder)"
    return 0
  fi
  printf '%s{"status":"listening","address":"%s"}\n' "$RESULT_PREFIX" "$address"
}

# Refused before anything is stored: a name the recipes don't know never gets a folder here.
if [ -n "$PROJECT" ] && ! load_recipe; then
  echo "remote-run.sh: $PROJECT/$SUITE is not a known repository" >&2
  exit 3
fi

command_name="${1:-}"
[ $# -gt 0 ] && shift
case "$command_name" in
  bases) cmd_bases ;;
  receive) cmd_receive "$@" ;;
  related) cmd_related "$@" ;;
  argv) cmd_argv "$@" ;;
  reporter) cmd_reporter "$@" ;;
  redactor) cmd_redactor "$@" ;;
  checks) cmd_checks "$@" ;;
  run) cmd_run "$@" ;;
  job) cmd_job "$@" ;;
  slot-job) cmd_slot_job "$@" ;;
  fetch) cmd_fetch "$@" ;;
  devapp-start) cmd_devapp_start "$@" ;;
  devapp-launch-env) cmd_devapp_launch_env "$@" ;;
  devapp-job) cmd_devapp_job "$@" ;;
  devapp-install) cmd_devapp_install "$@" ;;
  devapp-win-install) cmd_devapp_win_install "$@" ;;
  devapp-serve) cmd_devapp_serve "$@" ;;
  devapp-hold) cmd_devapp_hold "$@" ;;
  devapp-probe) cmd_devapp_probe "$@" ;;
  devapp-shell) cmd_devapp_shell "$@" ;;
  devapp-stop) cmd_devapp_stop "$@" ;;
  devapp-sr) cmd_devapp_sr "$@" ;;
  devapp-extend) cmd_devapp_extend "$@" ;;
  devapp-reopen) cmd_devapp_reopen "$@" ;;
  devapp-status) cmd_devapp_status ;;
  devapp-load) cmd_devapp_load "$@" ;;
  devapp-worker-start) cmd_devapp_worker_start "$@" ;;
  devapp-worker-do) cmd_devapp_worker_do "$@" ;;
  devapp-authkeys) cmd_devapp_authkeys "$@" ;;
  devapp-worker-stop) cmd_devapp_worker_stop "$@" ;;
  devapp-worker-hold) cmd_devapp_worker_hold "$@" ;;
  devapp-worker-resume) cmd_devapp_worker_resume "$@" ;;
  devapp-worker-linux-space) cmd_devapp_worker_linux_space "$@" ;;
  devapp-coordinator) cmd_devapp_coordinator "$@" ;;
  devapp-providers) cmd_devapp_providers ;;
  devapp-sign-ins) cmd_devapp_sign_ins "$@" ;;
  *) echo "usage: remote-run.sh bases|receive|related|argv|reporter|checks|run|fetch|devapp-start|devapp-launch-env|devapp-probe|devapp-shell|devapp-stop|devapp-extend|devapp-status|devapp-sr|devapp-load|devapp-providers|devapp-sign-ins|devapp-worker-start|devapp-worker-stop|devapp-worker-hold|devapp-worker-resume|devapp-worker-linux-space|devapp-coordinator" >&2; exit 2 ;;
esac
