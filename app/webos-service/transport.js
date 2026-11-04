const net = require('net')
const tls = require('tls')
const https = require('https')

const ALLOWED_HOSTS = ['api.boramoraboom.ru', 'api.teleos.club', 'api.srvkp.net', 'api.srvkp.com', 'api.service-kp.com']
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

function failure(code) {
  const error = new Error(code)

  error.code = code

  return error
}

function validateRequest(options) {
  let url

  try {
    url = new URL(options.url)
  } catch {
    throw failure('INVALID_REQUEST')
  }

  const proxy = options.proxy

  if (
    url.protocol !== 'https:' ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password ||
    url.hash ||
    !ALLOWED_HOSTS.includes(url.hostname) ||
    (!/^\/(v1|oauth2)\//.test(url.pathname) && !(options.method === 'GET' && url.pathname.startsWith('/manifest/'))) ||
    !['GET', 'POST'].includes(options.method) ||
    (options.body !== undefined && (typeof options.body !== 'string' || Buffer.byteLength(options.body) > 65536)) ||
    !proxy ||
    typeof proxy.host !== 'string' ||
    !/^[a-zA-Z0-9.:-]{1,253}$/.test(proxy.host) ||
    !Number.isInteger(proxy.port) ||
    proxy.port < 1 ||
    proxy.port > 65535 ||
    typeof proxy.username !== 'string' ||
    typeof proxy.password !== 'string' ||
    Buffer.byteLength(proxy.username) > 255 ||
    Buffer.byteLength(proxy.password) > 255 ||
    Boolean(proxy.username) !== Boolean(proxy.password)
  )
    throw failure('INVALID_REQUEST')

  return url
}

// SOCKS5 resolves the API hostname at the proxy, avoiding the TV's DNS route.
function openTunnel(proxy, hostname, port, timeoutMs) {
  let socket
  let finish
  const promise = new Promise((resolve, reject) => {
    let settled = false
    let buffered = Buffer.alloc(0)
    let stage = 'greeting'
    const timer = setTimeout(() => finish(failure('REQUEST_TIMEOUT')), timeoutMs)
    const fail = () => finish(failure('PROXY_CONNECT'))

    finish = (error) => {
      if (settled) return

      settled = true
      clearTimeout(timer)
      socket.removeListener('data', onData)
      socket.removeListener('error', fail)
      socket.removeListener('end', fail)
      socket.removeListener('close', fail)
      if (error) {
        socket.destroy()
        reject(error)
      } else {
        socket.pause()
        if (buffered.length) socket.unshift(buffered)

        resolve(socket)
      }
    }

    const connect = () => {
      stage = 'connect'
      const host = Buffer.from(hostname)
      const target = Buffer.alloc(7 + host.length)

      target.set([5, 1, 0, 3, host.length])
      host.copy(target, 5)
      target.writeUInt16BE(port, 5 + host.length)
      socket.write(target)
    }

    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      if (buffered.length > 1024) return finish(failure('PROXY_CONNECT'))

      while (buffered.length) {
        if (stage === 'greeting' || stage === 'auth') {
          if (buffered.length < 2) return

          const version = buffered[0]
          const result = buffered[1]

          buffered = buffered.subarray(2)
          if (stage === 'auth') {
            if (version !== 1 || result !== 0) return finish(failure('PROXY_AUTH'))

            connect()
          } else if (version !== 5) {
            return finish(failure('PROXY_CONNECT'))
          } else if (result === 2 && proxy.username) {
            stage = 'auth'
            const username = Buffer.from(proxy.username)
            const password = Buffer.from(proxy.password)

            socket.write(Buffer.concat([Buffer.from([1, username.length]), username, Buffer.from([password.length]), password]))
          } else if (result === 0 && !proxy.username) {
            connect()
          } else {
            return finish(failure('PROXY_AUTH'))
          }
        } else {
          if (buffered.length < 5) return
          if (buffered[0] !== 5 || buffered[1] !== 0 || buffered[2] !== 0) return finish(failure('PROXY_CONNECT'))

          const length = buffered[3] === 1 ? 10 : buffered[3] === 4 ? 22 : buffered[3] === 3 ? 7 + buffered[4] : 0

          if (!length) return finish(failure('PROXY_CONNECT'))
          if (buffered.length < length) return

          buffered = buffered.subarray(length)

          return finish()
        }
      }
    }

    socket = net.connect({ host: proxy.host, port: proxy.port })
    socket.on('error', fail)
    socket.on('end', fail)
    socket.on('close', fail)
    socket.on('data', onData)
    socket.once('connect', () => socket.write(Buffer.from([5, 1, proxy.username ? 2 : 0])))
  })

  return { promise, cancel: () => finish(failure('ABORTED')) }
}

function requestThroughProxy(options) {
  let tunnel
  let socket
  let agent
  let request
  let finish
  const promise = new Promise((resolve, reject) => {
    let settled = false
    let timer

    finish = (error, result) => {
      if (settled) return

      settled = true
      clearTimeout(timer)
      if (tunnel) tunnel.cancel()
      if (request) request.destroy()
      if (agent) agent.destroy()
      if (socket) socket.destroy()
      if (error) reject(error)
      else resolve(result)
    }

    let url

    try {
      url = validateRequest(options)
    } catch {
      finish(failure('INVALID_REQUEST'))

      return
    }

    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.min(15000, options.timeoutMs)) : 8000

    timer = setTimeout(() => finish(failure('REQUEST_TIMEOUT')), timeoutMs)
    tunnel = openTunnel(options.proxy, url.hostname, 443, timeoutMs)
    tunnel.promise
      .then(
        (connection) => {
          socket = connection
          if (settled) {
            socket.destroy()

            return
          }

          agent = new https.Agent({ keepAlive: false, maxSockets: 1 })
          // Leave certificate and hostname validation enabled; never pass the proxy's identity to TLS.
          agent.createConnection = () => tls.connect({ socket, servername: url.hostname, rejectUnauthorized: true })
          const headers = { Accept: 'application/json', 'Accept-Encoding': 'identity' }

          if (options.body !== undefined) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
            headers['Content-Length'] = Buffer.byteLength(options.body)
          }

          request = https.request(url, { agent, method: options.method, headers }, (response) => {
            const chunks = []
            let size = 0

            response.on('data', (chunk) => {
              size += chunk.length
              if (size > MAX_RESPONSE_BYTES) {
                finish(failure('RESPONSE_TOO_LARGE'))
                response.destroy()

                return
              }

              chunks.push(chunk)
            })
            response.on('error', () => finish(failure('NETWORK_ERROR')))
            response.on('aborted', () => finish(failure('NETWORK_ERROR')))
            response.on('end', () => finish(null, { status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
          })
          request.on('error', () => finish(failure('NETWORK_ERROR')))
          request.end(options.body)
        },
        (error) => finish(error),
      )
      .catch(() => finish(failure('NETWORK_ERROR')))
  })

  return { promise, cancel: () => finish(failure('ABORTED')) }
}

module.exports = { ALLOWED_HOSTS, MAX_RESPONSE_BYTES, validateRequest, openTunnel, requestThroughProxy }
