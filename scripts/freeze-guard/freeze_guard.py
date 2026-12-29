#!/usr/bin/python3
"""Wakes Harness when macOS pauses it for lack of memory, and warns before that happens.

On 28 December 2026 macOS ran out of room for compressed memory and paused Harness's main process at 04:23. Nothing
was logged, and Harness sat frozen for two hours: a paused process cannot notice that it is paused, so this has to run
outside it. `fseventsd`, the macOS file-change service, had grown to 109 GB.

launchd runs one short check every minute (see --install):
- Freeze: the kernel marks a process it paused this way (PROC_FLAG_PA_SUSP). The mark stays after the process carries
  on, so a freeze is the mark plus no processor time at all over a few seconds. SIGCONT wakes it; no work is lost.
- Restarts: when the root job in scripts/fseventsd-restart has restarted fseventsd, it says so and names what to reopen.
- Memory, every five minutes: how much swap is used, and how big fseventsd is. Free swap is no guide, because macOS
  adds swap files as it needs them. One reading an hour goes in the log, to show when growth starts.

It never stops, restarts or quits anything. A Harness stopped on purpose (SIGSTOP) does not carry the mark and is left
alone. Python because reading the mark needs a system call that Node cannot make without a native module.

  python3 freeze_guard.py --install | --uninstall | --status
"""

import ctypes
import json
import os
import plistlib
import re
import signal
import struct
import subprocess
import sys
import time

LABEL = 'com.harness.freeze-guard'
HARNESS = '/Applications/Harness.app/Contents/MacOS/Harness'
HOME = os.path.expanduser('~')
FOLDER = os.path.join(HOME, '.orchestrator', 'freeze-guard')
STATE = os.path.join(FOLDER, 'state.json')
LOG = os.path.join(HOME, 'Library', 'Logs', 'harness-freeze-guard.log')
RESTART_JOB = '/Library/Application Support/com.harness.fseventsd-restart'
PLIST = os.path.join(HOME, 'Library', 'LaunchAgents', LABEL + '.plist')

CHECK_SECONDS = 60
MEMORY_CHECK_SECONDS = 5 * 60
HISTORY_SECONDS = 3600
FREEZE_SAMPLE_SECONDS = 5
WAKE_SETTLE_SECONDS = 5
MAX_WAKES_PER_HOUR = 5
REPEAT_SECONDS = {'warn': 6 * 3600, 'urgent': 3600}
LOG_LIMIT_BYTES = 256 * 1024

GB = 1024 ** 3
# Swap stood at about 76 GB when Harness was paused. fseventsd normally uses well under 1 GB.
SWAP_GB = {'warn': 40, 'urgent': 60}
FSEVENTSD_GB = {'warn': 8, 'urgent': 40}
# With the restart job installed, a warning means it has not kept the size down.
FSEVENTSD_OVER_RESTART_LIMIT_GB = 4
URGENT_STAYS_SECONDS = 3600
RESTART_STAYS_SECONDS = 24 * 3600
RANK = {None: 0, 'warn': 1, 'urgent': 2}

PROC_PIDTBSDINFO, PROC_PIDTASKINFO = 3, 4
PROC_FLAG_PA_SUSP = 0x1000


# --- What macOS says ---------------------------------------------------------------------------------------------

class Mac:
    """The real system. Tests pass a stand-in with the same methods."""

    def __init__(self):
        self.lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)

    def find(self, executable):
        """Process IDs running exactly this program, so helpers and test copies never match."""
        ids = (ctypes.c_int * 16384)()
        count = self.lib.proc_listallpids(ids, ctypes.sizeof(ids))
        found = []
        path = ctypes.create_string_buffer(4096)
        for pid in ids[:max(count, 0)]:
            if pid > 0 and self.lib.proc_pidpath(pid, path, len(path)) > 0 and os.fsdecode(path.value) == executable:
                found.append(pid)
        return found

    def _info(self, pid, flavour, size):
        data = ctypes.create_string_buffer(size)
        got = self.lib.proc_pidinfo(pid, flavour, ctypes.c_uint64(0), data, size)
        return data.raw if got == size else None

    def paused_by_macos(self, pid):
        data = self._info(pid, PROC_PIDTBSDINFO, 136)
        return bool(data and struct.unpack_from('I', data, 0)[0] & PROC_FLAG_PA_SUSP)

    def cpu_time(self, pid):
        """Processor time used so far, or None when the process has gone. Only compared with itself."""
        data = self._info(pid, PROC_PIDTASKINFO, 96)
        return sum(struct.unpack_from('QQ', data, 16)) if data else None

    def wake(self, pid):
        os.kill(pid, signal.SIGCONT)

    def swap_used_gb(self):
        libc = ctypes.CDLL(None, use_errno=True)
        data = ctypes.create_string_buffer(32)
        size = ctypes.c_size_t(len(data))
        if libc.sysctlbyname(b'vm.swapusage', data, ctypes.byref(size), None, ctypes.c_size_t(0)) != 0:
            raise OSError('Could not read swap use')
        return struct.unpack_from('QQQ', data.raw, 0)[2] / GB

    def biggest(self):
        """Every program, biggest first, so fseventsd is found however many are bigger."""
        text = subprocess.run(['/usr/bin/top', '-l', '1', '-o', 'mem', '-stats', 'pid,mem,command'],
                              capture_output=True, text=True, errors='replace', timeout=30, check=True).stdout
        return parse_top(text)

    def restart_limit_gb(self):
        """The size at which the root job restarts fseventsd, or None when that job is not installed or cannot work."""
        try:
            return float(read_text(os.path.join(RESTART_JOB, 'limit-gb')) or '')
        except ValueError:  # the job does nothing without a proper limit either, so the usual warning applies
            return None

    def last_restart(self):
        """The root job's last restart of fseventsd as (time, GB), or None."""
        text = read_text(os.path.join(RESTART_JOB, 'last-restart'))
        if not text:
            return None
        at, size = text.split()
        return float(at), float(size)

    def notify(self, title, text, stays_seconds=0):
        """Shows a dialog that stays up for that long, or an ordinary notification."""
        script = ('on run argv\n display dialog (item 2 of argv) with title (item 1 of argv) buttons {"OK"} '
                  f'default button 1 with icon caution giving up after {stays_seconds}\nend run' if stays_seconds else
                  'on run argv\n display notification (item 2 of argv) with title (item 1 of argv)\nend run')
        subprocess.Popen(['/usr/bin/osascript', '-e', script, title, text], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

    def sleep(self, seconds):
        time.sleep(seconds)

    def now(self):
        return time.time()


def read_text(path):
    """The file's text, or None when there is no such file."""
    try:
        with open(path, encoding='utf-8') as file:
            return file.read()
    except FileNotFoundError:
        return None


def parse_top(text):
    """[(name, GB)] from `top -stats pid,mem,command`, biggest first."""
    units = {'B': 1 / GB, 'K': 1024 / GB, 'M': 1024 ** 2 / GB, 'G': 1, 'T': 1024}
    rows = re.findall(r'^\s*\d+\s+([\d.]+)([BKMGT])[+-]?\s+(\S.*?)\s*$', text, re.MULTILINE)
    return [(name, float(amount) * units[unit]) for amount, unit, name in rows]


# --- Checks ------------------------------------------------------------------------------------------------------

def level(value, limits):
    return 'urgent' if value >= limits['urgent'] else 'warn' if value >= limits['warn'] else None


def is_frozen(mac, pid):
    if not mac.paused_by_macos(pid):
        return False
    before = mac.cpu_time(pid)
    mac.sleep(FREEZE_SAMPLE_SECONDS)
    after = mac.cpu_time(pid)
    return before is not None and before == after


def check_freeze(mac, state, log, executable=HARNESS, name='Harness'):
    """Wakes a paused process. Returns 'not-running', 'ok', 'woken', 'still-frozen' or 'gave-up'."""
    pids = mac.find(executable)
    result = 'ok' if pids else 'not-running'
    for pid in pids:
        if not is_frozen(mac, pid):
            continue
        now = mac.now()
        wakes = [at for at in state.get('wakes', []) if 0 <= now - at < 3600]
        state['wakes'] = wakes
        if len(wakes) >= MAX_WAKES_PER_HOUR:
            result = 'gave-up'
            if alert(mac, state, 'gave-up', 'urgent', f'{name} keeps freezing',
                     f'macOS has paused {name} {len(wakes)} times in the last hour because memory has run out, so it '
                     'has been left paused for now. Close some large apps or restart the Mac.'):
                log(f'{name} ({pid}) is paused again; left alone after {len(wakes)} wakes in an hour')
            continue
        wakes.append(now)
        before = mac.cpu_time(pid)
        mac.wake(pid)
        mac.sleep(WAKE_SETTLE_SECONDS)
        after = mac.cpu_time(pid)
        if before is not None and after is not None and after > before:
            result = 'woken'
            log(f'{name} ({pid}) was paused by macOS and has been woken')
            mac.notify(f'{name} was frozen and is running again',
                       'macOS paused it because memory ran out. No work was lost, but it can happen again until '
                       'memory is freed.')
        else:
            result = 'still-frozen'
            log(f'{name} ({pid}) was paused by macOS and did not wake')
            alert(mac, state, 'still-frozen', 'urgent', f'{name} is frozen',
                  f'macOS paused {name} because memory ran out, and waking it did not work. Restart the Mac.')
    return result


def check_restart(mac, state, log):
    """Tells James once about each restart by the root job. Returns 'told' or None."""
    last = mac.last_restart()
    if last is None or last[0] == state.get('restartSeen'):
        return None
    at, size = last
    state['restartSeen'] = at
    if mac.now() - at > RESTART_STAYS_SECONDS:
        return None
    log(f'fseventsd was restarted at {size:.1f} GB')
    when = time.strftime('%H:%M', time.localtime(at))
    mac.notify('The macOS file-change service was restarted',
               f'It had grown to {size:.1f} GB, so it was restarted at {when} to free the memory.\n\n'
               'Please close and reopen VS Code, and restart any "ng serve", or they will not notice file changes. '
               'Harness recovers by itself in about a minute, but can miss changes made meanwhile in folders on other computers.',
               RESTART_STAYS_SECONDS)
    return 'told'


def check_memory(mac, state, log):
    """Warns about swap and fseventsd. Returns the level: None, 'warn' or 'urgent'."""
    now = mac.now()
    if 0 <= now - state.get('memoryCheckedAt', 0) < MEMORY_CHECK_SECONDS:
        return state.get('memoryLevel')
    state['memoryCheckedAt'] = now
    swap = mac.swap_used_gb()
    biggest = mac.biggest()
    events = max((size for name, size in biggest if name == 'fseventsd'), default=0)
    restart_at = mac.restart_limit_gb()
    limits = dict(FSEVENTSD_GB)
    if restart_at is not None:
        limits['warn'] = restart_at + FSEVENTSD_OVER_RESTART_LIMIT_GB
    found = max(level(swap, SWAP_GB), level(events, limits), key=RANK.get)
    state['memoryLevel'] = found
    name, size = biggest[0] if biggest else ('unknown', 0)
    reading = f'swap used {swap:.1f} GB, fseventsd {events:.1f} GB, biggest {name} {size:.1f} GB'
    if not 0 <= now - state.get('readingLoggedAt', 0) < HISTORY_SECONDS:
        state['readingLoggedAt'] = now
        log(f'Reading: {reading}')
    # fseventsd has its own alert, so that an earlier warning about something else cannot hide it.
    alerts = state.get('alerts', {})
    key = 'fseventsd' if level(events, limits) else 'memory'
    if key == 'memory':
        alerts.pop('fseventsd', None)
    if found is None:
        alerts.pop('memory', None)
        return None
    if key == 'fseventsd':
        failed = '' if restart_at is None else ' and has not been restarted automatically'
        cause = (f'fseventsd, the macOS file-change service, has grown to {events:.0f} GB{failed}. '
                 'Restarting the Mac clears it.')
    else:
        cause = f'The biggest program is {name} at {size:.0f} GB. Closing it or restarting the Mac frees memory.'
    title = 'Memory is nearly out' if found == 'urgent' else 'Memory is getting low'
    advice = ' macOS may pause Harness. Use "Pause for restart" in Harness first.' if found == 'urgent' else ''
    if alert(mac, state, key, found, title, f'{cause}{advice}'):
        log(f'{title}: {reading}')
    return found


def alert(mac, state, key, severity, title, text):
    """Shows a message once, then again only if it gets worse or enough time has passed. True when shown."""
    alerts = state.setdefault('alerts', {})
    last = alerts.get(key)
    now = mac.now()
    if last and RANK[severity] <= RANK[last['level']] and 0 <= now - last['at'] < REPEAT_SECONDS[severity]:
        return False
    alerts[key] = {'level': severity, 'at': now}
    mac.notify(title, text, URGENT_STAYS_SECONDS if severity == 'urgent' else 0)
    return True


def run_checks(mac, state, log):
    """One failing check must not stop the other: the freeze check matters most when memory tools are failing."""
    results = {}
    for name, check in (('freeze', check_freeze), ('restart', check_restart), ('memory', check_memory)):
        try:
            results[name] = check(mac, state, log)
        except Exception as error:  # noqa: BLE001 - logged, and tried again in a minute
            results[name] = 'failed'
            log(f'The {name} check failed: {error!r}')
    return results


# --- Files and launchd -------------------------------------------------------------------------------------------

def read_state(path=STATE):
    try:
        with open(path, encoding='utf-8') as file:
            value = json.load(file)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_state(state, path=STATE):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    with open(path + '.tmp', 'w', encoding='utf-8') as file:
        json.dump(state, file)
    os.replace(path + '.tmp', path)


def write_log(line, path=LOG):
    if os.path.exists(path) and os.path.getsize(path) > LOG_LIMIT_BYTES:
        os.replace(path, path + '.1')
    with open(path, 'a', encoding='utf-8') as file:
        file.write(time.strftime('%Y-%m-%d %H:%M:%S ') + line + '\n')


def launch_agent(script):
    return plistlib.dumps({
        'Label': LABEL,
        'ProgramArguments': ['/usr/bin/python3', '-I', script],
        'StartInterval': CHECK_SECONDS,
        'RunAtLoad': True,
    })


def launchctl(*args, check=True):
    return subprocess.run(['/bin/launchctl', *args], capture_output=True, text=True, check=check)


def install():
    os.makedirs(FOLDER, mode=0o700, exist_ok=True)
    os.makedirs(os.path.dirname(PLIST), exist_ok=True)
    script = os.path.join(FOLDER, 'freeze_guard.py')
    if os.path.realpath(__file__) != os.path.realpath(script):
        with open(__file__, 'rb') as source, open(script + '.tmp', 'wb') as target:
            target.write(source.read())
        os.replace(script + '.tmp', script)
    with open(PLIST, 'wb') as file:
        file.write(launch_agent(script))
    domain = f'gui/{os.getuid()}'
    launchctl('bootout', f'{domain}/{LABEL}', check=False)
    for attempt in range(5):  # bootout returns before launchd has finished removing the old copy
        if launchctl('bootstrap', domain, PLIST, check=False).returncode == 0:
            break
        time.sleep(1)
    launchctl('print', f'{domain}/{LABEL}')
    print(f'Installed. It checks every {CHECK_SECONDS} seconds and starts again at login.\nLog: {LOG}')


def uninstall():
    launchctl('bootout', f'gui/{os.getuid()}/{LABEL}', check=False)
    if os.path.exists(PLIST):
        os.remove(PLIST)
    print('Removed. The log and the copied script were kept.')


def status(mac):
    loaded = launchctl('print', f'gui/{os.getuid()}/{LABEL}', check=False).returncode == 0
    biggest = mac.biggest()
    pids = mac.find(HARNESS)
    print(json.dumps({
        'installed': loaded,
        'harness': 'not running' if not pids else 'frozen' if any(is_frozen(mac, pid) for pid in pids) else 'running',
        'swapUsedGb': round(mac.swap_used_gb(), 1),
        'biggest': [{'name': name, 'gb': round(size, 1)} for name, size in biggest[:3]],
        'state': read_state(),
    }, indent=2))


def main(args):
    if sys.platform != 'darwin':
        raise SystemExit('This check is for a Mac.')
    if args == ['--install']:
        return install()
    if args == ['--uninstall']:
        return uninstall()
    if args == ['--status']:
        return status(Mac())
    if args:
        raise SystemExit('Use --install, --uninstall or --status.')
    state = read_state()
    try:
        run_checks(Mac(), state, write_log)
    finally:
        write_state(state)
    return None


if __name__ == '__main__':
    main(sys.argv[1:])
