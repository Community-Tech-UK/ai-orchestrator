"""Renew the Claude sign-ins the test Mac's scheduled jobs use. Run in a terminal, locally or over `ssh -t`.

Each sign-in lasts about 30 days. Accounts with more than 20 days left are skipped, so it is safe to run again.
The computer's own ~/.claude account is left alone. Prints no tokens. Reads the account list from Harness's settings and changes nothing there.
"""
import datetime, json, os, subprocess, sys

HARNESS = os.path.expanduser('~/Library/Application Support/harness')
CLAUDE = os.path.expanduser('~/.local/bin/claude')
KEYCHAIN = os.path.expanduser('~/Library/Keychains/login.keychain-db')
KEEP = datetime.timedelta(days=20)


def env_for(profile):
    # BROWSER stops the link opening on the test Mac, whose browser is signed in to a different account.
    return {**os.environ, 'CLAUDE_CONFIG_DIR': f"{HARNESS}/claude-cli-profiles/{profile['id']}", 'BROWSER': '/usr/bin/true'}


def status(profile):
    out = subprocess.run([CLAUDE, 'auth', 'status', '--json'], env=env_for(profile), capture_output=True, text=True).stdout
    return json.loads(out)


def ends(s):
    # Like 2027-01-09T21:56:47.722Z; the test Mac's Python does not accept the Z.
    return datetime.datetime.fromisoformat(s['loginExpiresAt'].replace('Z', '+00:00'))


def problem(profile):
    """Why this account still needs signing in, or None."""
    try:
        s = status(profile)
    except ValueError:
        return 'its sign-in could not be checked'
    if not s.get('loggedIn'):
        return 'signed out'
    expected = profile.get('expectedIdentity')
    if expected and (s.get('email') or '').lower() != expected.lower():
        return f"signed in as the wrong account ({s.get('email')})"
    if not s.get('loginExpiresAt') or ends(s) < datetime.datetime.now(datetime.timezone.utc) + KEEP:
        return 'sign-in ended or ending soon'
    return None


print("First, the test Mac's login password, so the new sign-ins can be saved.")
if subprocess.run(['security', 'unlock-keychain', KEYCHAIN]).returncode:
    sys.exit('That password was not accepted. Nothing was changed; run the command again.')

with open(f'{HARNESS}/settings.json') as f:
    profiles = [p for p in json.load(f)['providerAccountProfiles']
                if p['provider'] == 'claude' and p['enabled'] and p['automationPolicy'] == 'allow-routed' and not p['isLegacy']]

for p in profiles:
    if not problem(p):
        continue
    email = p.get('expectedIdentity')
    print(f"\n=== {p['label']}: open the link below while signed in to Claude as {email or 'this account'}, approve, paste the code here.")
    print('    (Press Ctrl+C to skip this account.)')
    try:
        subprocess.run([CLAUDE, 'auth', 'login', *(['--email', email] if email else [])], env=env_for(p))
    except KeyboardInterrupt:
        print('\nSkipped.')

print('\nResult:')
for p in profiles:
    why = problem(p)
    end = '' if why else ' until ' + ends(status(p)).strftime('%d %B')
    print(f"  {p['label']}: {why or 'signed in' + end}")
