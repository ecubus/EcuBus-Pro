import axios from 'axios'
import { net } from 'electron'

// Keep Axios response handling while Chromium negotiates the system proxy and HTTPS tunnel.
export const electronHttp = axios.create({
  adapter: 'fetch',
  env: {
    fetch(input, init) {
      const url = new URL(input instanceof Request ? input.url : input)
      // Electron also supports file: and custom protocols. IPC requests are HTTP(S) only.
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error('Expected an HTTP or HTTPS URL')
      }
      return net.fetch(input instanceof URL ? input.href : input, {
        ...init,
        credentials: 'omit',
        bypassCustomProtocolHandlers: true
      })
    }
  }
})
