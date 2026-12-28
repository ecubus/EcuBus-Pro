import { describe, expect, it } from 'vitest'
import { ignoreDialogDismissal } from '../../src/renderer/src/views/uds/network/dialog'

describe('Network dialog dismissal', () => {
  it.each(['cancel', 'close'])('handles the %s action', async (action) => {
    await expect(Promise.reject(action).catch(ignoreDialogDismissal)).resolves.toBeUndefined()
  })

  it.each([new Error('cancel'), 'failed'])('preserves unexpected errors (%s)', async (reason) => {
    await expect(Promise.reject(reason).catch(ignoreDialogDismissal)).rejects.toBe(reason)
  })
})
