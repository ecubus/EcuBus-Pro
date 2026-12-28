import type { AxiosRequestConfig } from 'axios'
import { ipcMain } from 'electron'
import { electronHttp } from '../http'

//fetch
ipcMain.handle('ipc-axios-get', async (event, url: string, options: AxiosRequestConfig) => {
  const response = await electronHttp.get(url, options)
  return response.data
})
