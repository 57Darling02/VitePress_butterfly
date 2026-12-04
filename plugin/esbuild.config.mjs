import esbuild from 'esbuild';

const production = process.argv[2] === 'production';

// Stamped into the bundle so the console can show which build is loaded.
// Second precision: several rebuilds can happen within one minute while
// iterating on the UI.
const buildStamp = new Date().toTimeString().slice(0, 8);

const context = await esbuild.context({
  banner: {
    js: '/* Obsidian plugin: VitePress Butterfly */',
  },
  bundle: true,
  // Keep non-ASCII text readable: the default escapes every CJK character to
  // \uXXXX, which bloats the bundle and makes it impossible to grep.
  charset: 'utf8',
  define: {
    __VPB_BUILD__: JSON.stringify(buildStamp),
  },
  entryPoints: ['src/main.ts'],
  external: ['obsidian', 'electron'],
  // Vendored plugin files are inlined verbatim, not parsed as modules.
  loader: {
    '.vendored': 'text',
  },
  format: 'cjs',
  logLevel: 'info',
  outfile: 'main.js',
  platform: 'browser',
  sourcemap: production ? false : 'inline',
  target: 'es2021',
});

if (production) {
  await context.rebuild();
  await context.dispose();
  console.log(`build ${buildStamp}`);
} else {
  await context.watch();
}
