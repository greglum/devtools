// cspell:ignore myhost
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClientEventBus } from '../src/client/client'

// In-memory BroadcastChannel mock where postMessage delivers to other open
// channels with the same name (including channels created in the same tab)
const mockBroadcastChannelInstances: Array<MockBroadcastChannel> = []
const openBroadcastChannels = new Map<string, Set<MockBroadcastChannel>>()

class MockBroadcastChannel {
  name: string
  closed = false
  onmessage: ((event: MessageEvent) => void) | null = null
  addEventListener = vi.fn<BroadcastChannel['addEventListener']>()
  removeEventListener = vi.fn<BroadcastChannel['removeEventListener']>()
  postMessage = vi.fn<BroadcastChannel['postMessage']>((data: unknown) => {
    if (this.closed) {
      throw new DOMException('Channel is closed', 'InvalidStateError')
    }
    const peers = openBroadcastChannels.get(this.name)
    if (!peers) return
    for (const peer of [...peers]) {
      if (peer !== this && !peer.closed) {
        peer.onmessage?.(new MessageEvent('message', { data }))
      }
    }
  })
  close = vi.fn<BroadcastChannel['close']>(() => {
    this.closed = true
    openBroadcastChannels.get(this.name)?.delete(this)
  })

  constructor(name: string) {
    this.name = name
    let peers = openBroadcastChannels.get(name)
    if (!peers) {
      peers = new Set()
      openBroadcastChannels.set(name, peers)
    }
    peers.add(this)
    mockBroadcastChannelInstances.push(this)
  }
}

// Track WebSocket and EventSource constructor calls
const mockWebSocketInstances: Array<any> = []
const mockEventSourceInstances: Array<any> = []

function createMockWebSocketClass() {
  const cls = class MockWebSocket {
    static OPEN = 1
    static CLOSED = 3
    url: string
    readyState = 1
    onmessage: any = null
    onclose: any = null
    onerror: any = null
    send = vi.fn<WebSocket['send']>()
    close = vi.fn<WebSocket['close']>()
    constructor(url: string) {
      this.url = url
      mockWebSocketInstances.push(this)
    }
  }
  return cls
}

function createMockEventSourceClass() {
  return class MockEventSource {
    url: string
    onmessage: any = null
    close = vi.fn<EventSource['close']>()
    constructor(url: string) {
      this.url = url
      mockEventSourceInstances.push(this)
    }
  }
}

function createConnectingWebSocketClass() {
  // Starts in CONNECTING state; tests flip readyState and fire onopen manually.
  return class ConnectingWebSocket {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSED = 3
    url: string
    readyState = 0 // CONNECTING
    onopen: any = null
    onmessage: any = null
    onclose: any = null
    onerror: any = null
    send = vi.fn<WebSocket['send']>()
    close = vi.fn<WebSocket['close']>()
    constructor(url: string) {
      this.url = url
      mockWebSocketInstances.push(this)
    }
  }
}

function createThrowingWebSocketClass() {
  return class ThrowingWebSocket {
    static OPEN = 1
    static CLOSED = 3
    constructor() {
      throw new Error('WS not available')
    }
  }
}

describe('ClientEventBus', () => {
  beforeEach(() => {
    mockWebSocketInstances.length = 0
    mockEventSourceInstances.length = 0
    mockBroadcastChannelInstances.length = 0
    openBroadcastChannels.clear()
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)
    vi.stubGlobal('WebSocket', createMockWebSocketClass())
    vi.stubGlobal('EventSource', createMockEventSourceClass())
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue({} as Response),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('constructor defaults', () => {
    it('should initialize with default values', () => {
      const bus = new ClientEventBus()
      bus.start()
      // Default does not connect to server bus, so no WS/SSE created
      expect(mockWebSocketInstances).toHaveLength(0)
      expect(mockEventSourceInstances).toHaveLength(0)
      bus.stop()
    })

    it('should prefer explicit config over bundler-injected defaults', () => {
      Object.assign(globalThis, {
        __TANSTACK_DEVTOOLS_PORT__: 4206,
        __TANSTACK_DEVTOOLS_HOST__: 'localhost',
        __TANSTACK_DEVTOOLS_PROTOCOL__: 'http',
      })

      let bus: ClientEventBus | undefined
      try {
        bus = new ClientEventBus({
          connectToServerBus: true,
          port: 443,
          host: 'devtools.example.com',
          protocol: 'https',
        })
        bus.start()

        expect(mockWebSocketInstances[0].url).toBe(
          'wss://devtools.example.com:443/__devtools/ws',
        )
      } finally {
        bus?.stop()
        Reflect.deleteProperty(globalThis, '__TANSTACK_DEVTOOLS_PORT__')
        Reflect.deleteProperty(globalThis, '__TANSTACK_DEVTOOLS_HOST__')
        Reflect.deleteProperty(globalThis, '__TANSTACK_DEVTOOLS_PROTOCOL__')
      }
    })
  })

  describe('connectWebSocket with protocol', () => {
    it('should use ws:// when protocol is http (default)', () => {
      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 4206,
        host: 'localhost',
        protocol: 'http',
      })
      bus.start()

      expect(mockWebSocketInstances).toHaveLength(1)
      expect(mockWebSocketInstances[0].url).toBe(
        'ws://localhost:4206/__devtools/ws',
      )
      bus.stop()
    })

    it('should use wss:// when protocol is https', () => {
      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 4206,
        host: 'localhost',
        protocol: 'https',
      })
      bus.start()

      expect(mockWebSocketInstances).toHaveLength(1)
      expect(mockWebSocketInstances[0].url).toBe(
        'wss://localhost:4206/__devtools/ws',
      )
      bus.stop()
    })

    it('should use custom host in WebSocket URL', () => {
      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 9999,
        host: 'myhost.local',
        protocol: 'http',
      })
      bus.start()

      expect(mockWebSocketInstances[0].url).toBe(
        'ws://myhost.local:9999/__devtools/ws',
      )
      bus.stop()
    })

    it('should use custom host and https in WebSocket URL', () => {
      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 443,
        host: 'secure.example.com',
        protocol: 'https',
      })
      bus.start()

      expect(mockWebSocketInstances[0].url).toBe(
        'wss://secure.example.com:443/__devtools/ws',
      )
      bus.stop()
    })
  })

  describe('connectSSE with protocol', () => {
    it('should use http:// when protocol is http', () => {
      // Make WebSocket constructor throw to force SSE fallback
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 4206,
        host: 'localhost',
        protocol: 'http',
      })
      bus.start()

      expect(mockEventSourceInstances).toHaveLength(1)
      expect(mockEventSourceInstances[0].url).toBe(
        'http://localhost:4206/__devtools/sse',
      )
      bus.stop()
    })

    it('should use https:// when protocol is https', () => {
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 4206,
        host: 'localhost',
        protocol: 'https',
      })
      bus.start()

      expect(mockEventSourceInstances).toHaveLength(1)
      expect(mockEventSourceInstances[0].url).toBe(
        'https://localhost:4206/__devtools/sse',
      )
      bus.stop()
    })

    it('should use custom host in SSE URL', () => {
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 8080,
        host: 'dev.example.com',
        protocol: 'https',
      })
      bus.start()

      expect(mockEventSourceInstances[0].url).toBe(
        'https://dev.example.com:8080/__devtools/sse',
      )
      bus.stop()
    })
  })

  describe('emitToServer with protocol and host', () => {
    it('should use correct protocol and host in fetch URL when using SSE fallback', () => {
      // Make WebSocket constructor throw to force SSE fallback
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({
        connectToServerBus: true,
        port: 9999,
        host: 'myhost',
        protocol: 'https',
      })
      bus.start()

      // Dispatch an event to trigger emitToServer
      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: {
            type: 'test-event',
            payload: { foo: 'bar' },
          },
        }),
      )

      expect(fetch).toHaveBeenCalledWith(
        'https://myhost:9999/__devtools/send',
        expect.objectContaining({
          method: 'POST',
          // JSON would make the browser send a preflight request first
          headers: { 'Content-Type': 'text/plain' },
        }),
      )
      bus.stop()
    })

    it('should use http://localhost by default in fetch URL', () => {
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({
        connectToServerBus: true,
      })
      bus.start()

      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: {
            type: 'test-event',
            payload: {},
          },
        }),
      )

      expect(fetch).toHaveBeenCalledWith(
        'http://localhost:4206/__devtools/send',
        expect.objectContaining({
          method: 'POST',
        }),
      )
      bus.stop()
    })
  })

  describe('emitToServer while WebSocket is connecting', () => {
    it('should queue events while connecting and flush them once the socket opens', () => {
      vi.stubGlobal('WebSocket', createConnectingWebSocketClass())

      const bus = new ClientEventBus({ connectToServerBus: true })
      bus.start()

      const socket = mockWebSocketInstances[0]
      expect(socket.readyState).toBe(0) // CONNECTING

      // Events emitted while connecting must not be sent yet...
      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: { type: 'queued:event', payload: { n: 1 } },
        }),
      )
      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: { type: 'queued:event', payload: { n: 2 } },
        }),
      )
      expect(socket.send).not.toHaveBeenCalled()

      // ...but flushed in order as soon as the connection opens.
      socket.readyState = 1 // OPEN
      socket.onopen?.()

      expect(socket.send).toHaveBeenCalledTimes(2)
      expect(socket.send.mock.calls[0][0]).toContain('"n":1')
      expect(socket.send.mock.calls[1][0]).toContain('"n":2')
      bus.stop()
    })

    it('should send immediately once the socket is open', () => {
      vi.stubGlobal('WebSocket', createConnectingWebSocketClass())

      const bus = new ClientEventBus({ connectToServerBus: true })
      bus.start()

      const socket = mockWebSocketInstances[0]
      socket.readyState = 1 // OPEN
      socket.onopen?.()

      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: { type: 'live:event', payload: {} },
        }),
      )

      expect(socket.send).toHaveBeenCalledTimes(1)
      bus.stop()
    })

    it('should drop queued events if the socket closes before opening', () => {
      vi.stubGlobal('WebSocket', createConnectingWebSocketClass())

      const bus = new ClientEventBus({ connectToServerBus: true })
      bus.start()

      const socket = mockWebSocketInstances[0]
      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: { type: 'queued:event', payload: {} },
        }),
      )

      // Connection fails before ever opening.
      socket.readyState = 3 // CLOSED
      socket.onclose?.()

      // Re-flushing (e.g. a late open) must not send the dropped events.
      socket.onopen?.()
      expect(socket.send).not.toHaveBeenCalled()
      bus.stop()
    })
  })

  describe('event dispatching', () => {
    it('should emit events to a subscribed listener', () => {
      const bus = new ClientEventBus()
      bus.start()
      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:event', handler)

      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: {
            type: 'test:event',
            payload: { foo: 'bar' },
          },
        }),
      )
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'test:event',
          detail: { type: 'test:event', payload: { foo: 'bar' } },
        }),
      )
      window.removeEventListener('test:event', handler)
      bus.stop()
    })

    it('should emit events to global listeners', () => {
      const bus = new ClientEventBus()
      bus.start()
      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('tanstack-devtools-global', handler)

      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: {
            type: 'test:event',
            payload: { foo: 'bar' },
          },
        }),
      )
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tanstack-devtools-global',
          detail: { type: 'test:event', payload: { foo: 'bar' } },
        }),
      )
      window.removeEventListener('tanstack-devtools-global', handler)
      bus.stop()
    })
  })

  describe('debug logging', () => {
    it('should log when debug is enabled', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const bus = new ClientEventBus({ debug: true })
      bus.start()

      expect(logSpy).toHaveBeenCalledWith(
        '🌴 [tanstack-devtools:client-bus]',
        'Initializing client event bus',
      )
      bus.stop()
    })

    it('should not log when debug is disabled', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const bus = new ClientEventBus({ debug: false })
      bus.start()

      expect(logSpy).not.toHaveBeenCalled()
      bus.stop()
    })
  })

  describe('stop()', () => {
    it('should clean up event listeners on stop', () => {
      const bus = new ClientEventBus()
      bus.start()

      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:cleanup', handler)

      bus.stop()

      // After stop, dispatching should not trigger the bus dispatcher
      // (but the direct listener on window still works)
      window.dispatchEvent(
        new CustomEvent('tanstack-dispatch-event', {
          detail: { type: 'test:cleanup', payload: {} },
        }),
      )
      expect(handler).not.toHaveBeenCalled()
      window.removeEventListener('test:cleanup', handler)
    })

    it('should close WebSocket on stop', () => {
      const bus = new ClientEventBus({ connectToServerBus: true })
      bus.start()

      expect(mockWebSocketInstances).toHaveLength(1)
      bus.stop()

      expect(mockWebSocketInstances[0].close).toHaveBeenCalledWith()
    })

    it('should close EventSource on stop', () => {
      vi.stubGlobal('WebSocket', createThrowingWebSocketClass())

      const bus = new ClientEventBus({ connectToServerBus: true })
      bus.start()

      expect(mockEventSourceInstances).toHaveLength(1)
      bus.stop()

      expect(mockEventSourceInstances[0].close).toHaveBeenCalledWith()
    })
  })

  describe('BroadcastChannel lifecycle', () => {
    it('should not deliver duplicate same-tab events after stop and remount', () => {
      const bus1 = new ClientEventBus()
      bus1.start()
      bus1.stop()

      const bus2 = new ClientEventBus()
      bus2.start()

      const specificHandler = vi.fn<(event: Event) => void>()
      const globalHandler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:remount', specificHandler)
      window.addEventListener('tanstack-devtools-global', globalHandler)

      try {
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:remount', payload: { count: 1 } },
          }),
        )

        expect(specificHandler).toHaveBeenCalledTimes(1)
        expect(globalHandler).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener('test:remount', specificHandler)
        window.removeEventListener('tanstack-devtools-global', globalHandler)
        bus2.stop()
      }
    })

    it('should close BroadcastChannel on stop and ignore subsequent cross-tab messages', () => {
      const bus = new ClientEventBus()
      bus.start()
      const channel = mockBroadcastChannelInstances[0]!
      const otherTab = new MockBroadcastChannel('tanstack-devtools')

      const specificHandler = vi.fn<(event: Event) => void>()
      const globalHandler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:cross-tab', specificHandler)
      window.addEventListener('tanstack-devtools-global', globalHandler)

      try {
        bus.stop()

        expect(channel.close).toHaveBeenCalledTimes(1)
        expect(channel.onmessage).toBeNull()

        otherTab.postMessage(
          JSON.stringify({
            type: 'test:cross-tab',
            payload: { from: 'other-tab' },
          }),
        )

        expect(specificHandler).not.toHaveBeenCalled()
        expect(globalHandler).not.toHaveBeenCalled()
      } finally {
        otherTab.close()
        window.removeEventListener('test:cross-tab', specificHandler)
        window.removeEventListener('tanstack-devtools-global', globalHandler)
      }
    })

    it('should reopen BroadcastChannel when start is called again after stop', () => {
      const bus = new ClientEventBus()
      bus.start()
      const firstChannel = mockBroadcastChannelInstances[0]!
      bus.stop()

      const receivedInTab = vi.fn<(event: Event) => void>()
      window.addEventListener('test:reopen', receivedInTab)
      let otherTab: MockBroadcastChannel | undefined

      try {
        bus.start()
        expect(mockBroadcastChannelInstances).toHaveLength(2)
        const secondChannel = mockBroadcastChannelInstances[1]!
        expect(firstChannel.closed).toBe(true)
        expect(secondChannel.closed).toBe(false)

        otherTab = new MockBroadcastChannel('tanstack-devtools')
        const receivedByOtherTab = vi.fn<(event: MessageEvent) => void>()
        otherTab.onmessage = receivedByOtherTab

        // Outgoing event after restart reaches other tabs and fires once locally
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:reopen', payload: { dir: 'out' } },
          }),
        )
        expect(receivedInTab).toHaveBeenCalledTimes(1)
        expect(receivedByOtherTab).toHaveBeenCalledTimes(1)

        // Incoming event from another tab after restart reaches local listeners once
        otherTab.postMessage(
          JSON.stringify({ type: 'test:reopen', payload: { dir: 'in' } }),
        )
        expect(receivedInTab).toHaveBeenCalledTimes(2)
      } finally {
        otherTab?.close()
        window.removeEventListener('test:reopen', receivedInTab)
        bus.stop()
      }
    })

    it('should not leak a second BroadcastChannel when start is called twice', () => {
      const bus = new ClientEventBus()
      bus.start()
      bus.start()

      expect(mockBroadcastChannelInstances).toHaveLength(1)

      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:double-start', handler)

      try {
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:double-start', payload: {} },
          }),
        )
        expect(handler).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener('test:double-start', handler)
        bus.stop()
      }

      expect(mockBroadcastChannelInstances[0]!.close).toHaveBeenCalledTimes(1)
    })

    it('should sync events across tabs without echoing incoming BroadcastChannel messages', () => {
      const bus = new ClientEventBus()
      bus.start()
      const busChannel = mockBroadcastChannelInstances[0]!
      const otherTab = new MockBroadcastChannel('tanstack-devtools')
      const otherTabHandler = vi.fn<(event: MessageEvent) => void>()
      otherTab.onmessage = otherTabHandler

      const specificHandler = vi.fn<(event: Event) => void>()
      const globalHandler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:sync', specificHandler)
      window.addEventListener('tanstack-devtools-global', globalHandler)

      try {
        // Outgoing event reaches other tab
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:sync', payload: { step: 1 } },
          }),
        )
        expect(otherTabHandler).toHaveBeenCalledTimes(1)
        expect(otherTabHandler.mock.calls[0]![0].data).toBe(
          JSON.stringify({ type: 'test:sync', payload: { step: 1 } }),
        )

        busChannel.postMessage.mockClear()
        otherTabHandler.mockClear()

        // Incoming event from other tab dispatches locally and does not echo back
        otherTab.postMessage(
          JSON.stringify({ type: 'test:sync', payload: { step: 2 } }),
        )
        expect(specificHandler).toHaveBeenCalledTimes(2)
        expect(globalHandler).toHaveBeenCalledTimes(2)
        expect(busChannel.postMessage).not.toHaveBeenCalled()
        expect(otherTabHandler).not.toHaveBeenCalled()
      } finally {
        otherTab.close()
        window.removeEventListener('test:sync', specificHandler)
        window.removeEventListener('tanstack-devtools-global', globalHandler)
        bus.stop()
      }
    })

    it('should not open BroadcastChannel before start is called', () => {
      const bus = new ClientEventBus()
      expect(mockBroadcastChannelInstances).toHaveLength(0)

      const otherTab = new MockBroadcastChannel('tanstack-devtools')
      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:before-start', handler)

      try {
        otherTab.postMessage(
          JSON.stringify({ type: 'test:before-start', payload: {} }),
        )
        expect(handler).not.toHaveBeenCalled()
        bus.stop()
      } finally {
        otherTab.close()
        window.removeEventListener('test:before-start', handler)
      }
    })

    it('should work when BroadcastChannel is undefined', () => {
      vi.stubGlobal('BroadcastChannel', undefined)

      const bus = new ClientEventBus()
      bus.start()

      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:no-bc', handler)

      try {
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:no-bc', payload: { ok: true } },
          }),
        )
        expect(handler).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener('test:no-bc', handler)
        bus.stop()
      }
    })

    it('should continue working without leaks when BroadcastChannel constructor throws', () => {
      vi.stubGlobal(
        'BroadcastChannel',
        class {
          constructor() {
            throw new DOMException('Access denied', 'SecurityError')
          }
        },
      )

      const bus1 = new ClientEventBus({ connectToServerBus: true })
      const bus2 = new ClientEventBus({ connectToServerBus: true })
      const handler = vi.fn<(event: Event) => void>()
      window.addEventListener('test:bc-throws', handler)

      try {
        expect(() => bus1.start()).not.toThrow()
        bus1.stop()
        expect(mockWebSocketInstances[0].close).toHaveBeenCalledTimes(1)

        expect(() => bus2.start()).not.toThrow()
        window.dispatchEvent(
          new CustomEvent('tanstack-dispatch-event', {
            detail: { type: 'test:bc-throws', payload: { ok: true } },
          }),
        )

        expect(handler).toHaveBeenCalledTimes(1)
        expect(mockWebSocketInstances[0].send).not.toHaveBeenCalled()
        expect(mockWebSocketInstances[1].send).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener('test:bc-throws', handler)
        bus1.stop()
        bus2.stop()
      }
    })

    it('should not open BroadcastChannel when window is undefined', () => {
      const originalWindow = globalThis.window
      vi.stubGlobal('window', undefined)

      try {
        const bus = new ClientEventBus()
        bus.start()
        bus.stop()
        expect(mockBroadcastChannelInstances).toHaveLength(0)
      } finally {
        vi.stubGlobal('window', originalWindow)
      }
    })
  })
})
