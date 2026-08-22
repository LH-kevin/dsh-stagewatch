/**
 * Build the browser half into `lib/client.js` in the module-loader bundle
 * format consumed by the web shell (`window.__ModuleLoader__.load`).
 *
 * The web shell's `ClientModuleLoader` executes a bundle only as a REGISTERED
 * factory: every module-body side effect lives in the factory closure and runs
 * at materialization (`factory(require)`), so the emitted file is a
 * self-contained CJS-style factory. Externals (shell-seeded runtime, React,
 * Cordis, dsh client packages) resolve through the loader's injected `require`
 * and must NOT be inlined.
 *
 * esbuild emits CJS whose free variables are exactly `require` / `module` /
 * `exports`, which the wrapper provides inside the factory closure.
 */
import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outFile = join(root, 'lib', 'client.js')
const bundleId = 'dsh-stagewatch'

/** Specifiers the browser shell resolves from its module table (never inlined). */
const externals = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-runtime',
  '@deepseek-ai/dsh-client-runtime/client',
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-client-connection/client',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-conversation',
  'react',
  'react-dom',
]

const result = await build({
  entryPoints: [join(root, 'src', 'client.tsx')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  external: externals,
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
})

const code = result.outputFiles[0].text
const wrapped = `window.__ModuleLoader__.load({
\tid: ${JSON.stringify(bundleId)},
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
${indent(code, '\t\t')}
\t\treturn module.exports;
\t}
});
`

await mkdir(dirname(outFile), { recursive: true })
await writeFile(outFile, wrapped)
console.log(`client bundle written: ${outFile} (${Buffer.byteLength(wrapped)} bytes)`)

function indent(text, prefix) {
  return text
    .split('\n')
    .map((line) => (line.length === 0 ? line : prefix + line))
    .join('\n')
}
