import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'

let contents: WebContents | null = null
let isAppUrl: (url: string) => boolean = () => false

export function bindSender(wc: WebContents, check: (url: string) => boolean) {
  contents = wc
  isAppUrl = check
}

/** Only the main window's own page may call the bridge, never a frame from another origin. */
function trusted(e: IpcMainEvent | IpcMainInvokeEvent) {
  return e.sender === contents && !!e.senderFrame && isAppUrl(e.senderFrame.url)
}

export function handle<A, R>(channel: string, validate: (a: unknown) => a is A, fn: (a: A) => R | Promise<R>) {
  ipcMain.removeHandler(channel)
  ipcMain.handle(channel, async (e, arg) => {
    if (!trusted(e)) throw new Error('untrusted sender')
    if (!validate(arg)) throw new Error('invalid input for ' + channel)
    return fn(arg)
  })
}

export function on<A>(channel: string, validate: (a: unknown) => a is A, fn: (a: A) => void) {
  ipcMain.removeAllListeners(channel)
  ipcMain.on(channel, (e, arg) => {
    if (trusted(e) && validate(arg)) fn(arg)
  })
}

export const any = (_: unknown): _ is unknown => true
export const isString = (a: unknown): a is string => typeof a === 'string'
