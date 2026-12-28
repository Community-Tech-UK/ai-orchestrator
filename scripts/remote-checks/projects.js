'use strict';
/**
 * The only other repositories that may go to the test machine. A repository is matched by its
 * real git folder, so a copy with the same name doesn't count, and its Plan Queue worktrees do.
 * Nothing under ~/work/ebrd ever goes. Adding a repository here needs James to name it, and a
 * matching recipe in remote-run.sh, which refuses anything it doesn't know.
 *
 * 12steps was measured on 7 November 2026 and stays on the Mac: see "Stage 5" in
 * docs/plans/2026-11-06-offload-heavy-work_plan*.md. Undistilled's backend tests are built for
 * macOS (205 failed on Linux), so it may go only to a test Mac. Its runner doesn't call
 * harness-remote-check.js yet: on 8 November 2026 two of its browser tests ("failure output of a
 * browser test") passed only in James's working copy and failed in any fresh checkout, this Mac's
 * included, so a run on the test Mac would have reported them.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanGitEnv } = require('./snapshot');

/**
 * `folder` is where the runner lives, relative to the repository. `sends` limits uncommitted files to the folders the
 * tests read. `sendsIgnored` names folders git ignores that go too when this copy has them: private data the tests
 * use if it is there and skip otherwise, which must never be committed (or un-ignored) to reach a Plan Queue copy.
 * `needsMac` keeps a suite off Linux test machines. `macOnly` is run here after a run on Linux: the
 * runner, then the files it runs, relative to `folder`. `macCommand` is a whole command run here after a run elsewhere passes.
 * `node` is the version for a repository with no Node file. Its Plan Queue checklist, where the queue may send one here,
 * is PROJECT_CHECKLISTS in src/main/plan-queue/plan-queue-gate-receipts.ts.
 */
const PROJECTS = [
  {
    id: 'work-finding',
    repository: 'work/communitytech/work-finding',
    suites: [
      {
        suite: 'desk',
        folder: 'apps/desk',
        nodeFile: 'apps/desk/.nvmrc',
        lockFile: 'apps/desk/package-lock.json',
        sends: ['apps'],
        // The historical CFP cohort, only in James's checkout: Desk's and Radar's cohort tests use it, or skip without it.
        sendsIgnored: ['_scratch/cfp-expansion-2026-09-08'],
        // Run from `folder` after a run elsewhere, as remote-run.sh leaves these out.
        macOnly: ['scripts/run-tests-quiet.mjs', 'test/unit/panelLayoutCss.test.ts'],
      },
      // Desk's web front end (Jest). It has no Node file of its own and uses Desk's, as its packages need Desk's.
      { suite: 'desk-web', folder: 'apps/desk/web', nodeFile: 'apps/desk/.nvmrc', lockFile: 'apps/desk/web/package-lock.json', sends: ['apps'] },
      { suite: 'radar', folder: 'apps/radar', nodeFile: 'apps/radar/.nvmrc', lockFile: 'apps/radar/package-lock.json', sends: ['apps'],
        sendsIgnored: ['_scratch/cfp-expansion-2026-09-08'] },
      // No Node file of its own either (its package asks for 24.x), so Desk's.
      { suite: 'runner', folder: 'apps/runner', nodeFile: 'apps/desk/.nvmrc', lockFile: 'apps/runner/package-lock.json', sends: ['apps'] },
    ],
  },
  {
    id: 'undistilled',
    repository: 'work/undistilled',
    suites: [
      {
        suite: 'all',
        folder: '.',
        nodeFile: '.nvmrc',
        lockFile: 'package-lock.json',
        needsMac: true,
      },
    ],
  },
  {
    id: 'lantern-hq',
    repository: 'work/lanternhq',
    suites: [
      // Its whole checklist: `npm run install:all`, then `npm run check`. Its browser tests measure layout, which comes
      // out differently on Linux, and open addresses such as northgate.localhost, which only a Mac looks up by itself.
      // The test Mac has no PHP.
      { suite: 'check', folder: '.', node: '24', lockFile: 'server/package-lock.json', needsMac: true,
        macCommand: ['npm', '--prefix', 'website', 'run', 'test:php'] },
    ],
  },
];

function gitPath(cwd, ...args) {
  return execFileSync('git', ['rev-parse', '--path-format=absolute', ...args], {
    cwd, encoding: 'utf8', env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

/**
 * Finds the recipe for a folder, or null when it isn't a listed repository or a folder with a
 * suite in it. `home` is only ever different in tests.
 */
function findProject(cwd, home = os.homedir()) {
  let commonDir;
  let root;
  try {
    commonDir = fs.realpathSync(gitPath(cwd, '--git-common-dir'));
    root = fs.realpathSync(gitPath(cwd, '--show-toplevel'));
  } catch {
    return null;
  }
  const realHome = fs.realpathSync(home);
  const project = PROJECTS.find(entry => path.join(realHome, entry.repository, '.git') === commonDir);
  if (!project) return null;
  const here = path.relative(root, fs.realpathSync(cwd)) || '.';
  const suite = project.suites.find(entry => entry.folder === here);
  return suite ? { id: project.id, root, ...suite } : null;
}

module.exports = { PROJECTS, findProject };
