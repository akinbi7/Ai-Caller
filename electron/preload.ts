import { contextBridge, ipcRenderer } from 'electron'
import type { MainEvents, RendererApi } from '../src/shared/ipc'

/**
 * Typed contextBridge preload. No nodeIntegration in the renderer.
 */
const api: RendererApi = {
  capabilities: () => ipcRenderer.invoke('sys:capabilities'),
  getState: () => ipcRenderer.invoke('state:get'),
  hideOverlay: () => ipcRenderer.invoke('overlay:hide'),
  showOverlay: () => ipcRenderer.invoke('overlay:show'),
  setOpacity: (v: number) => ipcRenderer.invoke('overlay:set-opacity', v),
  setClickThrough: (on: boolean) => ipcRenderer.invoke('overlay:set-clickthrough', on),
  setDocked: (docked: boolean) => ipcRenderer.invoke('overlay:set-docked', docked),
  sessionStart: () => ipcRenderer.invoke('session:start'),
  sessionPause: () => ipcRenderer.invoke('session:pause'),
  sessionResume: () => ipcRenderer.invoke('session:resume'),
  sessionEnd: () => ipcRenderer.invoke('session:end'),
  sessionGet: () => ipcRenderer.invoke('session:get'),
  endSessionAndReturn: () => ipcRenderer.invoke('session:end-and-return'),
  sessionsList: () => ipcRenderer.invoke('sessions:list'),
  sessionsRemove: (id) => ipcRenderer.invoke('sessions:remove', id),
  scheduleList: () => ipcRenderer.invoke('schedule:list'),
  scheduleAdd: (call) => ipcRenderer.invoke('schedule:add', call),
  scheduleRemove: (id) => ipcRenderer.invoke('schedule:remove', id),
  answerNow: () => ipcRenderer.invoke('answer:now'),
  answerShorter: () => ipcRenderer.invoke('answer:shorter'),
  answerExpand: () => ipcRenderer.invoke('answer:expand'),
  setAnswerMode: (mode: 'auto' | 'manual') => ipcRenderer.invoke('answer:mode', mode),
  answerDebug: (q: string) => ipcRenderer.invoke('answer:debug', q),
  answerScreenshot: () => ipcRenderer.invoke('answer:screenshot'),
  snipGetCapture: () => ipcRenderer.invoke('snip:get-capture'),
  snipSelect: (rect) => ipcRenderer.invoke('snip:select', rect),
  snipCancel: () => ipcRenderer.invoke('snip:cancel'),
  // M4 library + setup window
  libList: () => ipcRenderer.invoke('lib:list'),
  libAdd: (kind) => ipcRenderer.invoke('lib:add', kind),
  libAddText: (kind, doc) => ipcRenderer.invoke('lib:add-text', kind, doc),
  libAddFile: (kind, meta, fileName, data) => ipcRenderer.invoke('lib:add-file', kind, meta, fileName, data),
  libRemove: (id) => ipcRenderer.invoke('lib:remove', id),
  libReingest: (id) => ipcRenderer.invoke('lib:reingest', id),
  libSetActiveJd: (id) => ipcRenderer.invoke('lib:set-active-jd', id),
  gapsAnalyze: () => ipcRenderer.invoke('gaps:analyze'),
  gapsGet: () => ipcRenderer.invoke('gaps:get'),
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  // Cloud / API providers (keys via DPAPI; never returned raw)
  providersList: () => ipcRenderer.invoke('providers:list'),
  providersSave: (config) => ipcRenderer.invoke('providers:save', config),
  providersDelete: (id) => ipcRenderer.invoke('providers:delete', id),
  providersSetKey: (id, key) => ipcRenderer.invoke('providers:set-key', id, key),
  providersDeleteKey: (id) => ipcRenderer.invoke('providers:delete-key', id),
  providersTest: (id) => ipcRenderer.invoke('providers:test', id),
  cloudSettingsGet: () => ipcRenderer.invoke('cloud-settings:get'),
  cloudSettingsSet: (patch) => ipcRenderer.invoke('cloud-settings:set', patch),
  openSetup: () => ipcRenderer.invoke('setup:open'),
  closeSetup: () => ipcRenderer.invoke('setup:close'),
  startMeeting: () => ipcRenderer.invoke('start-meeting'),
}

contextBridge.exposeInMainWorld('api', api)

// Typed event subscription helper.
function on<K extends keyof MainEvents>(event: K, cb: MainEvents[K]): void {
  ipcRenderer.on(event, (_e, ...args) => (cb as (...a: unknown[]) => void)(...args))
}
contextBridge.exposeInMainWorld('on', on)
