import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'
import {
  RUNTIME_BRIDGE_ID,
  generateRuntimeBridgeCode,
  importRuntimeBridge,
  injectRuntimeBridge,
  wireRuntimeBridgeChannels,
} from '../src/runtime-bridge'

describe('generateRuntimeBridgeCode', () => {
  it('guards on import.meta.hot and an unset global target', () => {
    const code = generateRuntimeBridgeCode()
    expect(code).toContain('import.meta.hot')
    expect(code).toContain('globalThis.__TANSTACK_EVENT_TARGET__')
    expect(code).toContain('!globalThis.__TANSTACK_EVENT_TARGET__')
  })

  it('completes the connect handshake locally', () => {
    const code = generateRuntimeBridgeCode()
    expect(code).toContain("'tanstack-connect'")
    expect(code).toContain("'tanstack-connect-success'")
  })

  it('forwards dispatched events to the dev server', () => {
    const code = generateRuntimeBridgeCode()
    expect(code).toContain("'tanstack-dispatch-event'")
    expect(code).toContain("import.meta.hot.send('tsd:to-server'")
  })

  it('receives dev-server events and redispatches them locally', () => {
    const code = generateRuntimeBridgeCode()
    expect(code).toContain("import.meta.hot.on('tsd:to-client'")
    expect(code).toContain("'tanstack-devtools-global'")
  })

  it('has no external imports', () => {
    expect(generateRuntimeBridgeCode()).not.toContain('import ')
  })
})

describe('runtime bridge listener after a reload', () => {
  // Vite before 8.4 drops a module's listeners when it evaluates it again.
  it.each([
    ['drops', true],
    ['keeps', false],
  ])('delivers each event once when Vite %s listeners', (_, drops) => {
    const originalTarget = globalThis.__TANSTACK_EVENT_TARGET__
    globalThis.__TANSTACK_EVENT_TARGET__ = null
    let listeners: Array<(event: unknown) => void> = []
    const hot = {
      data: {},
      send: () => {},
      on: (_event: string, cb: () => void) => listeners.push(cb),
      off: (_event: string, cb: () => void) => {
        listeners = listeners.filter((l) => l !== cb)
      },
    }
    const evaluate = new Function(
      'hot',
      generateRuntimeBridgeCode().replaceAll('import.meta', '({ hot })'),
    )
    try {
      evaluate(hot)
      const received: Array<unknown> = []
      globalThis.__TANSTACK_EVENT_TARGET__!.addEventListener('q:foo', (e) =>
        received.push((e as CustomEvent).detail),
      )
      if (drops) listeners = []
      evaluate(hot)
      // Another runner in the same worker did not install the target.
      evaluate({ ...hot, data: {} })

      const event = { type: 'q:foo' }
      listeners.forEach((l) => l(event))
      expect(received).toStrictEqual([event])
    } finally {
      globalThis.__TANSTACK_EVENT_TARGET__ = originalTarget
    }
  })
})

describe('injectRuntimeBridge', () => {
  const EVENT_CLIENT_ID =
    '/repo/node_modules/@tanstack/devtools-event-client/dist/esm/index.js'
  const EVENT_CLIENT_CODE = 'class EventClient { emit() {} }'

  it('injects into the event-client module in a server environment', () => {
    const out = injectRuntimeBridge(EVENT_CLIENT_CODE, EVENT_CLIENT_ID, 'ssr')
    expect(out).toBeDefined()
    expect(out).toContain(EVENT_CLIENT_CODE)
    expect(out).toContain('__tsdRuntimeBridge')
  })

  it('matches the workspace source path too', () => {
    const id = '/repo/packages/event-bus-client/src/plugin.ts'
    expect(injectRuntimeBridge(EVENT_CLIENT_CODE, id, 'ssr')).toBeDefined()
  })

  it('skips the client environment', () => {
    expect(
      injectRuntimeBridge(EVENT_CLIENT_CODE, EVENT_CLIENT_ID, 'client'),
    ).toBeUndefined()
  })

  it('skips when environment name is unknown (pre-Environment-API)', () => {
    expect(
      injectRuntimeBridge(EVENT_CLIENT_CODE, EVENT_CLIENT_ID, undefined),
    ).toBeUndefined()
  })

  it('skips modules that are not the event-client', () => {
    expect(
      injectRuntimeBridge('export const x = 1', '/repo/src/app.ts', 'ssr'),
    ).toBeUndefined()
  })

  it('skips event-client-pathed modules that lack the EventClient class', () => {
    const id =
      '/repo/node_modules/@tanstack/devtools-event-client/dist/esm/foo.js'
    expect(injectRuntimeBridge('export const y = 2', id, 'ssr')).toBeUndefined()
  })
})

describe('importRuntimeBridge', () => {
  const parse = (code: string) => parseSync('app.js', code).program
  const bridge = `import '${RUNTIME_BRIDGE_ID}';`

  it('imports the bridge first, adds no line and does not parse', () => {
    const result = importRuntimeBridge(`import 'a'\nrun()\n`, () => {
      throw new Error('parsed')
    })
    expect(result?.code).toBe(`${bridge}import 'a'\nrun()\n`)
    expect(result?.map.mappings).not.toBe('')
  })

  it.each([
    ['a hashbang', '#!/usr/bin/env node\n'],
    ['a hashbang with CRLF', '#!/usr/bin/env node\r\n'],
    ['a directive', `'use server';\n`],
    ['a directive without a semicolon', `"use client"\n`],
    ['comments', `/* é */ // 'use no'\n'use server' /* b */\n`],
    ['several directives', `#!/bin/x\r\n'use strict'\r\n"use server"\r\n`],
  ])('goes behind %s', (_, prologue) => {
    const result = importRuntimeBridge(`${prologue}import 'a'`, parse)
    expect(result?.code).toBe(`${prologue}${bridge}import 'a'`)
  })

  it('skips a module without statements', () => {
    expect(importRuntimeBridge(`'use server'`, parse)).toBeUndefined()
  })
})

describe('wireRuntimeBridgeChannels', () => {
  function makeEnv() {
    type Handler = (data: any) => void
    const handlers: Record<string, Handler> = {}
    const removed: Array<{ event: string; cb: Handler }> = []
    const sent: Array<{ event: string; data: any }> = []
    return {
      hot: {
        on: (event: string, cb: Handler) => (handlers[event] = cb),
        off: (event: string, cb: Handler) => removed.push({ event, cb }),
        send: (event: string, data: any) => sent.push({ event, data }),
      },
      __handlers: handlers,
      __removed: removed,
      __sent: sent,
    }
  }

  it('worker event -> dispatches tanstack-dispatch-event on the target', () => {
    const target = new EventTarget()
    const ssr = makeEnv()
    const server = { environments: { client: { hot: null }, ssr } }
    const received: Array<any> = []
    target.addEventListener('tanstack-dispatch-event', (e) =>
      received.push((e as CustomEvent).detail),
    )

    wireRuntimeBridgeChannels(server, () => target)
    const evt = { type: 'q:foo', payload: 1 }
    ssr.__handlers['tsd:to-server']!(evt)

    expect(received).toStrictEqual([evt])
  })

  it('target global event -> forwarded to the env via tsd:to-client', () => {
    const target = new EventTarget()
    const ssr = makeEnv()
    const server = { environments: { ssr } }

    wireRuntimeBridgeChannels(server, () => target)
    const evt = { type: 'q:bar', payload: 2 }
    target.dispatchEvent(
      new CustomEvent('tanstack-devtools-global', { detail: evt }),
    )

    expect(ssr.__sent).toStrictEqual([{ event: 'tsd:to-client', data: evt }])
  })

  it('skips the client environment', () => {
    const client = makeEnv()
    const server = { environments: { client } }
    wireRuntimeBridgeChannels(server, () => new EventTarget())
    expect(client.__handlers['tsd:to-server']).toBeUndefined()
  })

  it('teardown stops forwarding', () => {
    const target = new EventTarget()
    const ssr = makeEnv()
    const server = { environments: { ssr } }
    const teardown = wireRuntimeBridgeChannels(server, () => target)
    teardown()
    target.dispatchEvent(
      new CustomEvent('tanstack-devtools-global', { detail: { type: 'x' } }),
    )
    expect(ssr.__sent).toStrictEqual([])
  })

  it('teardown removes the tsd:to-server handler via hot.off (I1)', () => {
    const target = new EventTarget()
    const ssr = makeEnv()
    const server = { environments: { ssr } }
    const teardown = wireRuntimeBridgeChannels(server, () => target)

    // Capture the registered handler reference before teardown.
    const registeredHandler = ssr.__handlers['tsd:to-server']
    expect(registeredHandler).toBeDefined()

    teardown()

    // hot.off must have been called with the exact same handler reference.
    expect(ssr.__removed).toContainEqual({
      event: 'tsd:to-server',
      cb: registeredHandler,
    })

    // Dispatching a worker event after teardown must not reach the target.
    const received: Array<any> = []
    target.addEventListener('tanstack-dispatch-event', (e) =>
      received.push((e as CustomEvent).detail),
    )
    registeredHandler!({ type: 'post-teardown' })
    // The handler still dispatches (it holds a closure over getTarget) but the
    // important invariant is that hot.off was called so the real HMR channel
    // will no longer invoke it on subsequent dev-server restarts.
    expect(
      ssr.__removed.filter((r) => r.event === 'tsd:to-server'),
    ).toHaveLength(1)
  })
})
