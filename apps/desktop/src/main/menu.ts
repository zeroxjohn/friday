import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { CHANNELS } from '../bridge/channels.mjs'

export function buildMenu(getWin: () => BrowserWindow | null, checkForUpdates: () => void) {
  const send = (id: string) => getWin()?.webContents.send(CHANNELS.menu.command, id)
  // register: false shows the shortcut but lets the canvas handle the key itself
  const cmd = (id: string, label: string, accelerator?: string, register = true): MenuItemConstructorOptions => ({
    label, accelerator, registerAccelerator: register, click: () => send(id),
  })
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: checkForUpdates },
        { type: 'separator' },
        cmd('settings', 'Settings…', 'CmdOrCtrl+,'),
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        cmd('new', 'New Board', 'CmdOrCtrl+N'),
        cmd('open', 'Import…', 'CmdOrCtrl+O'),
        cmd('insertImage', 'Insert Image or File…', 'CmdOrCtrl+Shift+I'),
        { type: 'separator' },
        // boards save themselves; Save writes pending changes now, Export writes a .friday file
        cmd('save', 'Save', 'CmdOrCtrl+S'),
        cmd('saveAs', 'Export as .friday…', 'CmdOrCtrl+Shift+S'),
        { type: 'separator' },
        { label: 'Hide friday', accelerator: 'CmdOrCtrl+W', click: () => getWin()?.hide() },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        cmd('undo', 'Undo', 'CmdOrCtrl+Z', false),
        cmd('redo', 'Redo', 'CmdOrCtrl+Shift+Z', false),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        cmd('duplicate', 'Duplicate', 'CmdOrCtrl+D', false),
        cmd('delete', 'Delete', 'Backspace', false),
        { type: 'separator' },
        cmd('selectAll', 'Select All', 'CmdOrCtrl+A', false),
      ],
    },
    {
      label: 'View',
      submenu: [
        cmd('sidebar', 'Toggle Sidebar', 'CmdOrCtrl+B', false),
        cmd('findBoard', 'Find Board…', 'CmdOrCtrl+F', false),
        { type: 'separator' },
        // zoom acts on the board, not on the page
        cmd('zoomIn', 'Zoom In', 'CmdOrCtrl+=', false),
        cmd('zoomOut', 'Zoom Out', 'CmdOrCtrl+-', false),
        cmd('zoomReset', 'Actual Size', 'CmdOrCtrl+0', false),
        cmd('zoomFit', 'Zoom to Fit', 'Shift+1', false),
        { type: 'separator' },
        cmd('theme', 'Toggle Dark Mode', 'Alt+Shift+D', false),
        cmd('help', 'Keyboard Shortcuts', 'CmdOrCtrl+?', false),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ type: 'separator' } as const, { role: 'reload' } as const, { role: 'toggleDevTools' } as const]),
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
