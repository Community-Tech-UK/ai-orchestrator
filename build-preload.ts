import * as esbuild from 'esbuild';

/** Where the bundle goes: compile-main.js names a place in its own compile folder. */
const outfile = process.argv[2];

async function build(): Promise<void> {
  if (!outfile) throw new Error('name the output file');
  await esbuild.build({
    entryPoints: ['src/preload/preload.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    outfile,
    format: 'cjs',
    external: ['electron'],
    tsconfig: 'tsconfig.electron.json',
    logLevel: 'info',
  });
}

build().catch((err) => {
  console.error('Preload build failed:', err);
  process.exit(1);
});
