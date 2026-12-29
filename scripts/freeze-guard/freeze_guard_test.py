"""Run with: python3 scripts/freeze-guard/freeze_guard_test.py (scripts/__tests__/freeze-guard.spec.ts runs it too)."""

import os
import plistlib
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
import freeze_guard as guard  # noqa: E402


class FakeMac:
    """A Mac whose clock only moves when something sleeps. A running process uses processor time as it does."""

    def __init__(self, marked=False, running=True, wakes=True, swap=5, biggest=(('Finder', 1),), present=True):
        self.marked, self.running, self.wakes, self.present = marked, running, wakes, present
        self.swap, self.top = swap, list(biggest)
        self.clock, self.cpu = 1_000_000.0, 100
        self.woken, self.messages = [], []
        self.restart_limit, self.restarted = None, None

    def find(self, _executable):
        return [42] if self.present else []

    def paused_by_macos(self, _pid):
        return self.marked

    def cpu_time(self, _pid):
        return self.cpu

    def wake(self, pid):
        self.woken.append(pid)
        self.running = self.wakes

    def swap_used_gb(self):
        return self.swap

    def biggest(self):
        return self.top

    def restart_limit_gb(self):
        return self.restart_limit

    def last_restart(self):
        return self.restarted

    def notify(self, title, text, stays_seconds=0):
        self.messages.append((title, text, stays_seconds))

    def sleep(self, seconds):
        self.clock += seconds
        self.cpu += seconds if self.running else 0

    def now(self):
        return self.clock


class FreezeTests(unittest.TestCase):
    def check(self, mac, state=None):
        self.lines = []
        return guard.check_freeze(mac, {} if state is None else state, self.lines.append)

    def test_wakes_a_process_macos_paused(self):
        mac = FakeMac(marked=True, running=False)
        self.assertEqual(self.check(mac), 'woken')
        self.assertEqual(mac.woken, [42])
        self.assertEqual(len(mac.messages), 1)
        self.assertEqual(len(self.lines), 1)

    def test_the_mark_left_behind_after_waking_is_not_a_freeze(self):
        mac = FakeMac(marked=True, running=True)
        self.assertEqual(self.check(mac), 'ok')
        self.assertEqual((mac.woken, mac.messages), ([], []))

    def test_an_idle_or_deliberately_stopped_process_is_left_alone(self):
        mac = FakeMac(marked=False, running=False)
        self.assertEqual(self.check(mac), 'ok')
        self.assertEqual(mac.woken, [])

    def test_harness_not_running(self):
        self.assertEqual(self.check(FakeMac(present=False)), 'not-running')

    def test_says_so_when_waking_does_not_work(self):
        mac = FakeMac(marked=True, running=False, wakes=False)
        self.assertEqual(self.check(mac), 'still-frozen')
        self.assertTrue(mac.messages[0][2])

    def test_stops_waking_after_the_hourly_limit_then_tries_again(self):
        mac, state = FakeMac(marked=True, running=False), {}
        for _ in range(guard.MAX_WAKES_PER_HOUR):
            mac.running = False
            self.assertEqual(self.check(mac, state), 'woken')
        mac.running = False
        self.assertEqual(self.check(mac, state), 'gave-up')
        shown = len(mac.messages)
        self.assertEqual(self.check(mac, state), 'gave-up')
        self.assertEqual(len(mac.messages), shown)
        mac.clock += 3600
        self.assertEqual(self.check(mac, state), 'woken')


class MemoryTests(unittest.TestCase):
    def check(self, mac, state):
        self.lines = []
        return guard.check_memory(mac, state, self.lines.append)

    def test_quiet_when_memory_is_fine(self):
        mac = FakeMac()
        self.assertIsNone(self.check(mac, {}))
        self.assertEqual(mac.messages, [])

    def test_names_fseventsd_when_it_has_grown(self):
        mac = FakeMac(swap=70, biggest=[('fseventsd', 109), ('Finder', 4)])
        self.assertEqual(self.check(mac, {}), 'urgent')
        title, text, urgent = mac.messages[0]
        self.assertEqual(title, 'Memory is nearly out')
        self.assertIn('109 GB', text)
        self.assertTrue(urgent)

    def test_finds_fseventsd_behind_a_bigger_program(self):
        mac = FakeMac(biggest=[('ollama', 60), ('fseventsd', 9)])
        self.assertEqual(self.check(mac, {}), 'warn')
        self.assertIn('fseventsd', mac.messages[0][1])

    def test_names_the_biggest_program_when_only_swap_is_high(self):
        mac = FakeMac(swap=45, biggest=[('node', 30)])
        self.assertEqual(self.check(mac, {}), 'warn')
        self.assertIn('node at 30 GB', mac.messages[0][1])
        self.assertFalse(mac.messages[0][2])

    def test_repeats_only_when_worse_or_after_the_wait(self):
        mac, state = FakeMac(swap=45), {}
        self.check(mac, state)
        mac.clock += 600
        self.check(mac, state)
        self.assertEqual(len(mac.messages), 1)
        mac.swap = 65
        mac.clock += 600
        self.check(mac, state)
        self.assertEqual(len(mac.messages), 2)
        mac.clock += guard.REPEAT_SECONDS['urgent']
        self.check(mac, state)
        self.assertEqual(len(mac.messages), 3)

    def test_an_earlier_swap_warning_does_not_hide_fseventsd(self):
        mac, state = FakeMac(swap=45, biggest=[('ollama', 30)]), {}
        self.check(mac, state)
        mac.clock += guard.MEMORY_CHECK_SECONDS
        mac.top = [('ollama', 30), ('fseventsd', 9)]
        for _ in range(2):
            self.check(mac, state)
            mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(['fseventsd' in message[1] for message in mac.messages], [False, True])

    def test_warns_again_when_fseventsd_regrows_while_swap_stays_high(self):
        mac, state = FakeMac(swap=45), {}
        for size in (9, 1, 9):
            mac.top = [('fseventsd', size)]
            self.check(mac, state)
            mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(sum('macOS file-change service' in text for _, text, _ in mac.messages), 2)

    def test_leaves_fseventsd_to_the_restart_job_until_well_over_its_limit(self):
        mac, state = FakeMac(biggest=[('fseventsd', 9)]), {}
        mac.restart_limit = 8
        self.assertIsNone(self.check(mac, state))
        mac.top = [('fseventsd', 12)]
        mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(self.check(mac, state), 'warn')
        self.assertIn('has not been restarted automatically', mac.messages[0][1])

    def test_warns_afresh_after_recovering(self):
        mac, state = FakeMac(swap=45), {}
        for swap in (45, 5, 45):
            mac.swap = swap
            self.check(mac, state)
            mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(len(mac.messages), 2)

    def test_looks_only_every_five_minutes(self):
        mac, state = FakeMac(), {}
        self.check(mac, state)
        mac.swap = 70
        mac.clock += 60
        self.assertIsNone(self.check(mac, state))
        mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(self.check(mac, state), 'urgent')

    def test_logs_one_reading_an_hour(self):
        mac, state, readings = FakeMac(biggest=[('fseventsd', 3)]), {}, 0
        for _ in range(24):
            self.check(mac, state)
            readings += sum(line.startswith('Reading: ') and 'fseventsd 3.0 GB' in line for line in self.lines)
            mac.clock += guard.MEMORY_CHECK_SECONDS
        self.assertEqual(readings, 2)


class RestartTests(unittest.TestCase):
    def test_tells_james_once_per_restart_and_what_to_reopen(self):
        mac, state = FakeMac(), {}
        guard.check_restart(mac, state, lambda _line: None)
        self.assertEqual(mac.messages, [])
        for at in (mac.clock - 30, mac.clock - 30, mac.clock - 10):
            mac.restarted = (at, 8.2)
            guard.check_restart(mac, state, lambda _line: None)
        self.assertEqual(len(mac.messages), 2)
        _, text, stays = mac.messages[0]
        self.assertIn('8.2 GB', text)
        self.assertIn('VS Code', text)
        self.assertEqual(stays, 24 * 3600)

    def test_says_nothing_about_an_old_restart(self):
        mac = FakeMac()
        mac.restarted = (mac.clock - 25 * 3600, 8.2)
        guard.check_restart(mac, {}, lambda _line: None)
        self.assertEqual(mac.messages, [])

    def test_reads_the_restart_jobs_files(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(guard, 'RESTART_JOB', folder):
            self.assertIsNone(guard.Mac.restart_limit_gb(None))
            self.assertIsNone(guard.Mac.last_restart(None))
            for name, text in (('limit-gb', '8\n'), ('last-restart', '1798000000 8.21\n')):
                with open(os.path.join(folder, name), 'w', encoding='utf-8') as file:
                    file.write(text)
            self.assertEqual(guard.Mac.restart_limit_gb(None), 8)
            self.assertEqual(guard.Mac.last_restart(None), (1798000000, 8.21))
            with open(os.path.join(folder, 'limit-gb'), 'w', encoding='utf-8') as file:
                file.write('8 GB\n')
            self.assertIsNone(guard.Mac.restart_limit_gb(None))
            for name in ('limit-gb', 'last-restart'):  # what a full disk leaves behind
                open(os.path.join(folder, name), 'w', encoding='utf-8').close()
            self.assertIsNone(guard.Mac.restart_limit_gb(None))
            self.assertIsNone(guard.Mac.last_restart(None))


class PlumbingTests(unittest.TestCase):
    def test_one_failing_check_does_not_stop_the_other(self):
        mac, lines = FakeMac(marked=True, running=False), []
        mac.swap_used_gb = lambda: (_ for _ in ()).throw(OSError('no'))
        self.assertEqual(guard.run_checks(mac, {}, lines.append), {'freeze': 'woken', 'restart': None, 'memory': 'failed'})
        self.assertIn('memory check failed', lines[-1])

    def test_reads_real_top_output(self):
        text = ('Processes: 1275 total, 8 running\nPhysMem: 118G used (12G wired, 35G compressor), 9002M unused.\n\n'
                'PID    MEM   COMMAND\n48805  109G+ fseventsd       \n953    4196M Finder          \n'
                '17289  1852M com.apple.Virtua\n12     900K- a b\n')
        rows = guard.parse_top(text)
        self.assertEqual([name for name, _ in rows], ['fseventsd', 'Finder', 'com.apple.Virtua', 'a b'])
        self.assertEqual(rows[0][1], 109)
        self.assertAlmostEqual(rows[1][1], 4.1, 1)

    def test_finds_fseventsd_behind_many_bigger_programs(self):
        def top(args, **_):
            rows = [f'{pid}  12G  node' for pid in range(1, 41)] + ['99  9G  fseventsd']
            limit = int(args[args.index('-n') + 1]) if '-n' in args else len(rows)
            return SimpleNamespace(stdout='\n'.join(rows[:limit]))

        with mock.patch.object(guard.subprocess, 'run', top):
            self.assertIn(('fseventsd', 9), guard.Mac.biggest(None))

    def test_state_survives_a_damaged_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'inner', 'state.json')
            self.assertEqual(guard.read_state(path), {})
            guard.write_state({'wakes': [1]}, path)
            self.assertEqual(guard.read_state(path), {'wakes': [1]})
            with open(path, 'w', encoding='utf-8') as file:
                file.write('{"wakes"')
            self.assertEqual(guard.read_state(path), {})

    def test_launch_agent_runs_the_copied_script_every_minute(self):
        job = plistlib.loads(guard.launch_agent('/a & b/freeze_guard.py'))
        self.assertEqual(job['ProgramArguments'][-1], '/a & b/freeze_guard.py')
        self.assertEqual((job['StartInterval'], job['RunAtLoad']), (60, True))


if __name__ == '__main__':
    unittest.main()
