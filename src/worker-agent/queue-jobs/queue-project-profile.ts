import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { gitTry } from './queue-git';
import { passesThroughLink } from './queue-job-folder';

const nested = {
  'lantern-hq': { setup: 'install:all', folders: ['server', 'web', 'website'] },
  'communitytech-work-finding': {
    // Desk's type check generates the Prisma client that Runner imports.
    setup: 'setup:desk:checks', folders: ['packages/contracts', 'apps/desk', 'apps/runner', 'apps/desk/web', 'apps/radar'],
  },
};

export type NestedProject = typeof nested[keyof typeof nested];
export interface ProjectStep { command: string; args: string[]; name: string }

interface Manifest { name?: string; scripts?: Record<string, unknown> }

async function manifest(bare: string, revision: string, file = 'package.json'): Promise<Manifest | null> {
  const contents = await gitTry(['show', `${revision}:${file}`], bare);
  if (!contents) return null;
  try { return JSON.parse(contents) as Manifest; }
  catch { return null; }
}

function profile(root: Manifest | null): NestedProject | undefined {
  if (root?.name === 'lantern-hq' || root?.name === 'communitytech-work-finding') return nested[root.name];
  return undefined;
}

export async function nestedProject(bare: string, revision: string): Promise<NestedProject | undefined> {
  return profile(await manifest(bare, revision));
}

function hasScript(pkg: Manifest | null, script: string): boolean {
  const value = pkg?.scripts?.[script];
  return typeof value === 'string' && value.trim().length > 0;
}

/** Select only known checks from committed build files. No plan or caller supplies a command. */
export async function projectSteps(bare: string, revision: string): Promise<ProjectStep[] | 'unsupported' | 'missing-script'> {
  const root = await manifest(bare, revision);
  if (!root) {
    const settings = await gitTry(['show', `${revision}:settings.gradle.kts`], bare);
    if (!settings || !/^rootProject\.name\s*=\s*"one-more-floor"\s*$/m.test(settings)
      || !await gitTry(['rev-parse', '--verify', `${revision}:gradle/wrapper/gradle-wrapper.jar`], bare)) return 'unsupported';
    // The same wrapper entry point on Windows and macOS, without a shell.
    return [{ command: 'java', args: ['-classpath', 'gradle/wrapper/gradle-wrapper.jar',
      'org.gradle.wrapper.GradleWrapperMain', '--no-daemon', 'classes', 'testClasses'], name: 'Compile the project and its tests' }];
  }
  const project = profile(root);
  if (project && !hasScript(root, project.setup)) return 'missing-script';
  const steps: ProjectStep[] = [];
  for (const folder of project?.folders ?? ['']) {
    const pkg = folder ? await manifest(bare, revision, `${folder}/package.json`) : root;
    const scripts = folder === 'packages/contracts' ? ['typecheck'] : ['typecheck', 'lint'];
    for (const script of scripts) {
      if (!hasScript(pkg, script)) return 'missing-script';
      const args = [...(folder ? ['--prefix', folder] : []), 'run', script];
      steps.push({ command: 'npm', args, name: `npm ${args.join(' ')}` });
    }
  }
  return steps;
}

/** Preserve relative links inside each locked install, and never write through a job's own link. */
export async function copyNestedDependencies(project: NestedProject, installedPath: string, folder: string): Promise<void> {
  for (const app of project.folders) {
    const relative = `${app}/node_modules`;
    if (await passesThroughLink(folder, relative) || await passesThroughLink(installedPath, relative)) {
      throw new Error('A dependency folder points elsewhere.');
    }
    const source = path.join(installedPath, relative);
    const target = path.join(folder, relative);
    if (!(await fs.readdir(source)).length) throw new Error('A required dependency folder is empty.');
    if (await fs.stat(target).then(() => true, () => false)) continue;
    await fs.cp(source, target, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
  }
}
