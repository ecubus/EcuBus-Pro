import { afterEach, describe, expect, it, vi } from 'vitest'
import { electronHttp } from 'src/main/http'

const fetch = vi.hoisted(() => vi.fn<typeof globalThis.fetch>())
vi.mock('electron', () => ({ net: { fetch } }))

const url = 'https://plugins.example.com/manifest.json'

afterEach(() => {
  fetch.mockReset()
})

describe('Electron HTTP client', () => {
  it('loads JSON through Chromium without sending session cookies', async () => {
    const manifest = { id: 'test-plugin' }
    fetch.mockResolvedValueOnce(Response.json(manifest))
    const response = await electronHttp.get(url)
    expect(response.data).toEqual(manifest)
    const request = new Request(...fetch.mock.calls[0])
    expect(request.url).toBe(url)
    expect(request.method).toBe('GET')
    expect(request.credentials).toBe('omit')
  })

  it('returns README text unchanged', async () => {
    const markdown = '# 中文插件\n'
    fetch.mockResolvedValueOnce(new Response(markdown))
    const response = await electronHttp.get('https://plugins.example.com/README.md')
    expect(response.data).toBe(markdown)
  })

  it('preserves binary plugin downloads', async () => {
    const zip = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0x00, 0xff)
    fetch.mockResolvedValueOnce(new Response(zip))
    const response = await electronHttp.get('https://plugins.example.com/plugin.zip', {
      responseType: 'arraybuffer'
    })
    expect(new Uint8Array(response.data)).toEqual(zip)
  })

  it('rejects HTTP 400 responses with the Axios status', async () => {
    fetch.mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))
    await expect(electronHttp.get(url)).rejects.toMatchObject({ response: { status: 400 } })
  })

  it('rejects local file URLs before calling Chromium', async () => {
    await expect(electronHttp.get('file:///private/file.txt')).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
})
