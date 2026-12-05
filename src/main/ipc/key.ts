import { ipcMain } from 'electron'
import EventEmitter from 'events'

const keyEvent = (global.keyEvent ??= new EventEmitter())
keyEvent.setMaxListeners(0)

ipcMain.on('ipc-key-down', (event, arg) => {
  keyEvent.emit('keydown', arg)
})
