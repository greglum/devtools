// @vitest-environment node
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DevEnvironment, createServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devtools } from '../src/plugin'
import type { ViteDevServer } from 'vite'

describe('runtime bridge import', () => {
  let root: string
  let server: ViteDevServer | undefined
  let startsWithDirective: boolean | undefined

  beforeAll(async () => {
    // The real path, as Vite resolves ids through symlinks such as macOS /var.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tsd-bridge-')))
    writeFileSync(join(root, 'app.ts'), `'use server'\nimport './dep'\n`)
    writeFileSync(join(root, 'dep.ts'), 'export {}\n')
    server = await createServer({
      root,
      mode: 'development',
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      environments: {
        // Runs its code outside the Vite process, like Nitro.
        isolated: {
          consumer: 'server',
          dev: {
            createEnvironment: (name, config) =>
              new DevEnvironment(name, config, { hot: false }),
          },
        },
      },
      plugins: [
        devtools({
          eventBusConfig: { port: 0 },
          consolePiping: { enabled: false },
        }),
        {
          name: 'reads-directives',
          enforce: 'post',
          transform(code, id) {
            if (id.endsWith('app.ts'))
              startsWithDirective = /^['"]use server/.test(code)
          },
        },
      ],
    })
  })

  afterAll(async () => {
    await server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  const depsOf = async (environment: string) => {
    const env = server!.environments[environment]!
    await env.transformRequest('/app.ts')
    const mod = await env.moduleGraph.getModuleByUrl('/app.ts')
    return [...mod!.importedModules].map((m) => m.id!.replace(root, ''))
  }

  it('loads the bridge first in an isolated server environment', async () => {
    await expect(depsOf('isolated')).resolves.toStrictEqual([
      '\0virtual:tanstack-devtools/runtime-bridge',
      '/dep.ts',
    ])
    expect(startsWithDirective).toBe(true)
  })

  it.each(['client', 'ssr'])('leaves the %s environment alone', async (env) => {
    await expect(depsOf(env)).resolves.toStrictEqual(['/dep.ts'])
  })
})
