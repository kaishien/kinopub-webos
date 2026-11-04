const Service = require('webos-service')
const { requestThroughProxy } = require('./transport')

const service = new Service('ru.vrnn.kinopub.proxy')
const pending = new Map()

function requestKey(message) {
  const id = message.payload && message.payload.id

  return typeof id === 'string' && id.length > 0 && id.length <= 128 ? JSON.stringify([message.sender, id]) : null
}

service.register('request', (message) => {
  const key = requestKey(message)

  if (!key || message.sender !== 'ru.vrnn.kinopub' || pending.has(key) || pending.size >= 32) {
    message.respond({ returnValue: false, errorCode: 'INVALID_REQUEST', errorText: 'Invalid proxy request' })

    return
  }

  const operation = requestThroughProxy(message.payload)

  pending.set(key, operation)
  operation.promise
    .then(
      (result) => message.respond({ returnValue: true, status: result.status, body: result.body }),
      (error) => message.respond({ returnValue: false, errorCode: error.code, errorText: error.code }),
    )
    .finally(() => pending.delete(key))
})

service.register('cancel', (message) => {
  const operation = pending.get(requestKey(message))

  if (operation) operation.cancel()

  message.respond({ returnValue: true })
})
