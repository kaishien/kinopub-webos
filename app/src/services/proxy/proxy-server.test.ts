/// <reference types="node" />
import { afterEach, describe, expect, it, vi } from 'vitest'
import net, { type Socket } from 'node:net'
import https from 'node:https'
import tls from 'node:tls'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { API_HOSTS } from '@/services/api/api.service'

const require = createRequire(import.meta.url)
const {
  ALLOWED_HOSTS,
  MAX_RESPONSE_BYTES,
  validateRequest,
  openTunnel,
  requestThroughProxy,
} = require('../../../webos-service/transport.js')
const proxy = { host: '127.0.0.1', port: 1080, username: '', password: '' }
const valid = { url: 'https://api.teleos.club/v1/user', method: 'GET', proxy }
const servers: net.Server[] = []
const sockets = new Set<Socket>()

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})

async function listen(handler: (socket: Socket) => void) {
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    handler(socket)
  })

  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return { ...proxy, port: (server.address() as net.AddressInfo).port }
}

async function socksServer(auth = false) {
  const packets: Buffer[] = []
  const config = await listen((socket) => {
    let stage = 'greeting'

    socket.on('data', (data) => {
      packets.push(data)
      if (stage === 'greeting') {
        stage = auth ? 'auth' : 'connect'
        socket.write(Buffer.from([5]))
        setTimeout(() => socket.write(Buffer.from([auth ? 2 : 0])), 1)
      } else if (stage === 'auth') {
        stage = 'connect'
        socket.write(Buffer.from([1, 0]))
      } else {
        stage = 'connected'
        socket.write(Buffer.from([5, 0, 0, 1]))
        setTimeout(() => socket.write(Buffer.from([127, 0, 0, 1, 1, 187])), 1)
      }
    })
  })

  return { config, packets }
}

describe('webOS SOCKS transport', () => {
  it('keeps the destination allowlist aligned with the app', () => {
    expect(ALLOWED_HOSTS).toEqual(API_HOSTS.map((host) => new URL(host).hostname))
  })

  it.each(API_HOSTS)('allows player playlists from API host %s', (host) => {
    const url = `${host}/manifest/hls4/signed-path/123.m3u8?quality=1080p`

    expect(validateRequest({ ...valid, url }).href).toBe(url)
  })

  it('keeps manifest requests read-only while preserving API form posts', () => {
    expect(() => validateRequest({ ...valid, url: 'https://api.teleos.club/manifest/hls4/123.m3u8', method: 'POST' })).toThrow(
      'INVALID_REQUEST',
    )
    expect(validateRequest({ ...valid, method: 'POST', body: 'watched=1' }).pathname).toBe('/v1/user')
    expect(validateRequest({ ...valid, url: 'https://api.teleos.club/oauth2/token', method: 'POST' }).pathname).toBe('/oauth2/token')
  })

  it.each([
    'http://api.teleos.club/v1/user',
    'https://api.teleos.club:8443/v1/user',
    'https://api.teleos.club.evil.test/v1/user',
    'https://api.teleos.club/video.mp4',
    'https://api.teleos.club/v1/../../video.mp4',
    'https://api.teleos.club/manifest/../video.mp4',
    'https://api.teleos.club/manifest-other/video.m3u8',
    'https://cdn.example/manifest/hls4/123.m3u8',
    'https://api.teleos.club.evil.test/manifest/hls4/123.m3u8',
    'http://api.teleos.club/manifest/hls4/123.m3u8',
    'https://username:password@api.teleos.club/v1/user',
  ])('rejects unsupported destinations: %s', (url) => {
    expect(() => validateRequest({ ...valid, url })).toThrow('INVALID_REQUEST')
  })

  it('rejects invalid proxy settings and oversized credentials or form bodies', () => {
    for (const changes of [{ port: 0 }, { host: 'host/path' }, { username: 'user' }, { username: 'я'.repeat(128), password: 'pass' }]) {
      expect(() => validateRequest({ ...valid, proxy: { ...proxy, ...changes } })).toThrow('INVALID_REQUEST')
    }

    expect(() => validateRequest({ ...valid, method: 'POST', body: 'x'.repeat(65537) })).toThrow('INVALID_REQUEST')
  })

  it('handles fragmented SOCKS replies and sends the destination hostname for remote DNS', async () => {
    const { config, packets } = await socksServer()
    const tunnel = openTunnel(config, 'api.teleos.club', 443, 1000)
    const socket = await tunnel.promise

    expect([...packets[0]]).toEqual([5, 1, 0])
    expect([...packets[1].subarray(0, 5)]).toEqual([5, 1, 0, 3, 15])
    expect(packets[1].subarray(5, -2).toString()).toBe('api.teleos.club')
    expect(packets[1].readUInt16BE(packets[1].length - 2)).toBe(443)
    socket.destroy()
  })

  it('performs username/password negotiation using byte lengths', async () => {
    const { config, packets } = await socksServer(true)
    const tunnel = openTunnel({ ...config, username: 'user', password: 'пароль' }, 'api.teleos.club', 443, 1000)
    const socket = await tunnel.promise

    expect([...packets[0]]).toEqual([5, 1, 2])
    expect(packets[1][0]).toBe(1)
    expect(packets[1][1]).toBe(4)
    expect(packets[1].subarray(2, 6).toString()).toBe('user')
    expect(packets[1][6]).toBe(Buffer.byteLength('пароль'))
    expect(packets[1].subarray(7).toString()).toBe('пароль')
    socket.destroy()
  })

  it('rejects bad credentials with a safe error and closes the socket', async () => {
    let closed = false
    const config = await listen((socket) => {
      let greeting = true

      socket.on('close', () => {
        closed = true
      })
      socket.on('data', () => {
        socket.write(Buffer.from(greeting ? [5, 2] : [1, 1]))
        greeting = false
      })
    })
    const operation = requestThroughProxy({ ...valid, proxy: { ...config, username: 'secret-user', password: 'secret-pass' } })

    await expect(operation.promise).rejects.toMatchObject({ code: 'PROXY_AUTH', message: 'PROXY_AUTH' })
    await vi.waitFor(() => expect(closed).toBe(true))
  })

  it('does not downgrade authenticated SOCKS to no-auth', async () => {
    const config = await listen((socket) => socket.once('data', () => socket.write(Buffer.from([5, 0]))))

    await expect(openTunnel({ ...config, username: 'user', password: 'pass' }, 'api.teleos.club', 443, 1000).promise).rejects.toMatchObject(
      { code: 'PROXY_AUTH' },
    )
  })

  it('times out a stalled handshake and destroys the connection', async () => {
    let closed = false
    const config = await listen((socket) => {
      socket.resume()
      socket.on('close', () => {
        closed = true
      })
    })

    await expect(requestThroughProxy({ ...valid, proxy: config, timeoutMs: 30 }).promise).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await vi.waitFor(() => expect(closed).toBe(true))
  })

  it('cancels a pending request without waiting for its timeout', async () => {
    const config = await listen((socket) => socket.resume())
    const operation = requestThroughProxy({ ...valid, proxy: config })
    const rejected = expect(operation.promise).rejects.toMatchObject({ code: 'ABORTED' })

    operation.cancel()
    await rejected
    operation.cancel()
  })

  it('rejects a closed handshake without hanging', async () => {
    const config = await listen((socket) => socket.once('data', () => socket.end(Buffer.from([5]))))

    await expect(openTunnel(config, 'api.teleos.club', 443, 1000).promise).rejects.toMatchObject({ code: 'PROXY_CONNECT' })
  })

  it.each([
    [5, 5, 0, 1, 0],
    [5, 0, 0, 9, 0],
  ])('rejects a failed or malformed connect response: %j', async (...reply) => {
    const config = await listen((socket) => {
      let greeting = true

      socket.on('data', () => {
        socket.write(Buffer.from(greeting ? [5, 0] : reply))
        greeting = false
      })
    })

    await expect(openTunnel(config, 'api.teleos.club', 443, 1000).promise).rejects.toMatchObject({ code: 'PROXY_CONNECT' })
  })

  it.each(['limit', 'aborted', 'timeout'] as const)('bounds HTTP response handling: %s', async (scenario) => {
    const { config } = await socksServer()
    const destroy = vi.fn()

    vi.spyOn(https, 'request').mockImplementation(((
      _url: URL,
      _options: https.RequestOptions,
      callback: (response: PassThrough) => void,
    ) => {
      return Object.assign(new EventEmitter(), {
        destroy,
        end() {
          const response = Object.assign(new PassThrough(), { statusCode: 200 })

          callback(response)
          if (scenario === 'limit') response.end(Buffer.alloc(MAX_RESPONSE_BYTES + 1))
          if (scenario === 'aborted') response.emit('aborted')
        },
      })
    }) as unknown as typeof https.request)
    const code = { limit: 'RESPONSE_TOO_LARGE', aborted: 'NETWORK_ERROR', timeout: 'REQUEST_TIMEOUT' }[scenario]

    await expect(requestThroughProxy({ ...valid, proxy: config, timeoutMs: 100 }).promise).rejects.toMatchObject({ code })
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('preserves HTTP status/body and form posts, while enabling TLS verification', async () => {
    const { config } = await socksServer()
    let requestOptions: https.RequestOptions | undefined
    let sentBody: string | undefined
    const tlsConnect = vi.spyOn(tls, 'connect').mockImplementation(() => new PassThrough() as unknown as tls.TLSSocket)

    vi.spyOn(https, 'request').mockImplementation(((url: URL, options: https.RequestOptions, callback: (response: PassThrough) => void) => {
      expect(url.hostname).toBe('api.teleos.club')
      requestOptions = options
      const agent = options.agent as https.Agent

      agent.createConnection({})
      const request = Object.assign(new EventEmitter(), {
        destroy: vi.fn(),
        end(body: string) {
          sentBody = body
          const response = Object.assign(new PassThrough(), { statusCode: 401 })

          callback(response)
          response.end('{"error":"expired"}')
        },
      })

      return request
    }) as unknown as typeof https.request)
    const result = await requestThroughProxy({ ...valid, proxy: config, method: 'POST', body: 'name=a%26b' }).promise

    expect(result).toEqual({ status: 401, body: '{"error":"expired"}' })
    expect(sentBody).toBe('name=a%26b')
    expect(requestOptions?.method).toBe('POST')
    expect(requestOptions?.headers).toMatchObject({ 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': 10 })
    expect(tlsConnect).toHaveBeenCalledWith(expect.objectContaining({ servername: 'api.teleos.club', rejectUnauthorized: true }))
  })
})

it('scopes cancellation by sender and rejects requests from unrelated apps', async () => {
  const handlers = new Map<string, (message: object) => void>()
  const cancel = vi.fn()
  const transport = vi.fn(() => ({ promise: new Promise(() => {}), cancel }))

  class FakeService {
    register(name: string, callback: (message: object) => void) {
      handlers.set(name, callback)
    }
  }
  const source = readFileSync(require.resolve('../../../webos-service/service.js'), 'utf8')

  runInNewContext(source, { require: (name: string) => (name === 'webos-service' ? FakeService : { requestThroughProxy: transport }) })
  const respond = vi.fn()

  handlers.get('request')!({ sender: 'ru.vrnn.kinopub', payload: { ...valid, id: 'request-1' }, respond })
  handlers.get('cancel')!({ sender: 'another.app', payload: { id: 'request-1' }, respond })
  expect(cancel).not.toHaveBeenCalled()
  handlers.get('cancel')!({ sender: 'ru.vrnn.kinopub', payload: { id: 'request-1' }, respond })
  expect(cancel).toHaveBeenCalledOnce()
  handlers.get('request')!({ sender: 'another.app', payload: { ...valid, id: 'request-2' }, respond })
  expect(transport).toHaveBeenCalledOnce()
  expect(respond).toHaveBeenLastCalledWith(expect.objectContaining({ returnValue: false, errorCode: 'INVALID_REQUEST' }))
})
