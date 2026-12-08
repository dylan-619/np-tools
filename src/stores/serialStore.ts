import { defineStore } from 'pinia'
import { ref } from 'vue'
import { listen } from '@tauri-apps/api/event'
import {
  listPorts,
  openPort,
  closePort,
  writePort,
  setDtr,
  setRts,
  stopRecording,
} from '../api/serialApi'
import type {
  SerialPortDescriptor,
  SerialOpenConfig,
  TerminalLogLine,
  IoChunk,
} from '../types/serial'
import { formatSerialConfig } from '../utils/serialFormat'

/**
 * UART 是公共日志面板，不能因为 KZ3 Cat.1 配置而把凭证写入内存日志、
 * 录制导出或屏幕。实际发送字节保持原样，只有回显文本被脱敏。
 */
function redactSensitiveTxText(text: string): string {
  const normalized = text.trim()
  if (/^MQTT_PASS:/i.test(normalized)) return 'MQTT_PASS:***'
  const parts = normalized.split(',')
  if (parts[0] !== '@CFG' || parts[1] !== '4G') return text
  if (parts[2] === 'INIT' && parts.length === 11) {
    parts[6] = '***'
    parts[7] = '***'
    return parts.join(',')
  }
  if ((parts[2] === 'USER' || parts[2] === 'PASS') && parts.length === 4) {
    parts[3] = '***'
    return parts.join(',')
  }
  return text
}

const SERIAL_CONFIG_STORAGE_KEY = 'np_tools_serial_config'

const DEFAULT_SERIAL_CONFIG: SerialOpenConfig = {
  path: '',
  baudRate: 115200,
  dataBits: 'eight',
  stopBits: 'one',
  parity: 'none',
  flowControl: 'none',
}

interface SerialConnectOptions {
  /** 仅供受控重启恢复使用，保留既有会话日志与流量计数。 */
  preserveSession?: boolean
}

interface SerialChunkListenerOptions {
  /**
   * 二进制协议（如 Modbus RTU）接管本段数据时不送入文本解码器，
   * 避免原始字节污染公共串口终端的行缓冲与日志。
   */
  suppressText?: boolean
}

interface SerialTxEvent {
  path: string
  text: string
  byteLength: number
}

function loadPersistedSerialConfig(): SerialOpenConfig {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_SERIAL_CONFIG }
  try {
    const stored = JSON.parse(localStorage.getItem(SERIAL_CONFIG_STORAGE_KEY) || '{}')
    return { ...DEFAULT_SERIAL_CONFIG, ...stored, path: '' }
  } catch {
    return { ...DEFAULT_SERIAL_CONFIG }
  }
}

export const useSerialStore = defineStore('serial', () => {
  const ports = ref<SerialPortDescriptor[]>([])
  const loading = ref(false)
  const errorMsg = ref('')

  const selectedPort = ref('')
  const connectedPort = ref<string | null>(null)
  const exclusiveOwner = ref('')
  let exclusiveToken: symbol | null = null
  let writesInFlight = 0
  const logs = ref<TerminalLogLine[]>([])
  const rxBytes = ref(0)
  const txBytes = ref(0)

  const dtrState = ref(false)
  const rtsState = ref(false)
  const isRecording = ref(false)

  const config = ref<SerialOpenConfig>(loadPersistedSerialConfig())

  // Decoder & buffer
  const decoder = new TextDecoder()
  let lineBuffer = ''
  const lineListeners = new Map<string, (line: string) => void>()
  const chunkListeners = new Map<string, (payload: Uint8Array, chunk: IoChunk) => void>()
  const chunkListenerOptions = new Map<string, SerialChunkListenerOptions>()

  /** 专用命令由 Rust 完成编码/写入；通用串口面板自身不走此事件，避免重复计数。 */
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    void listen<SerialTxEvent>('serial-tx', ({ payload }) => {
      if (payload.path !== connectedPort.value) return
      txBytes.value += payload.byteLength
      appendLog('tx', redactSensitiveTxText(payload.text))
    }).catch((error) => {
      console.warn('监听串口 TX 回显失败:', error)
    })
  }

  function registerLineListener(id: string, listener: (line: string) => void) {
    lineListeners.set(id, listener)
  }

  function unregisterLineListener(id: string) {
    lineListeners.delete(id)
  }

  function registerChunkListener(
    id: string,
    listener: (payload: Uint8Array, chunk: IoChunk) => void,
    options: SerialChunkListenerOptions = {}
  ) {
    chunkListeners.set(id, listener)
    chunkListenerOptions.set(id, options)
  }

  function unregisterChunkListener(id: string) {
    chunkListeners.delete(id)
    chunkListenerOptions.delete(id)
  }

  function getTimeString(): string {
    const d = new Date()
    return `${d.getHours().toString().padStart(2, '0')}:${d
      .getMinutes()
      .toString()
      .padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}.${d
      .getMilliseconds()
      .toString()
      .padStart(3, '0')}`
  }

  function cleanAnsiText(raw: string): string {
    if (!raw) return ''
    return raw
      // Strip ANSI escape sequences like \x1b[0;32m or \x1b[0m
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      // Strip non-printable control characters except \t
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .trim()
  }

  function parseLogLevel(text: string): 'INFO' | 'WARN' | 'ERROR' | 'DEBUG' | 'RAW' {
    const upper = text.toUpperCase()
    if (
      upper.includes('[ERROR]') ||
      upper.includes('ERROR:') ||
      upper.includes('ERR:') ||
      upper.includes('DBGE') ||
      upper.includes('FAILED')
    ) {
      return 'ERROR'
    }
    if (
      upper.includes('[WARN]') ||
      upper.includes('WARN:') ||
      upper.includes('WARNING') ||
      upper.includes('DBGW')
    ) {
      return 'WARN'
    }
    if (
      upper.includes('[INFO]') ||
      upper.includes('INFO:') ||
      upper.includes('DEVINFO') ||
      upper.includes('DEVINFO:') ||
      upper.includes('DBGI')
    ) {
      return 'INFO'
    }
    if (upper.includes('[DEBUG]') || upper.includes('DEBUG:') || upper.includes('DBG')) {
      return 'DEBUG'
    }
    return 'RAW'
  }

  function appendLog(direction: 'rx' | 'tx', text: string) {
    const timeStr = getTimeString()
    const cleanedText = direction === 'rx' ? cleanAnsiText(text) : text
    if (!cleanedText) return

    const logItem: TerminalLogLine = {
      id: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      direction,
      text: cleanedText,
      timestamp: timeStr,
      level: parseLogLevel(cleanedText),
    }

    logs.value.push(logItem)
    if (logs.value.length > 5000) {
      logs.value.splice(0, logs.value.length - 5000)
    }
  }

  let flushTimer: number | null = null
  function flushLineBuffer() {
    const cleaned = cleanAnsiText(lineBuffer)
    if (cleaned) {
      appendLog('rx', cleaned)
      for (const listener of lineListeners.values()) {
        try {
          listener(cleaned)
        } catch (e) {
          console.error('Line listener error:', e)
        }
      }
    }
    lineBuffer = ''
  }

  async function refreshPorts() {
    loading.value = true
    errorMsg.value = ''
    try {
      ports.value = await listPorts()
      if (ports.value.length > 0 && !selectedPort.value) {
        selectedPort.value = ports.value[0].portName
      } else if (ports.value.length === 0) {
        selectedPort.value = ''
      }
    } catch (err: any) {
      errorMsg.value = `扫描串口失败: ${String(err)}`
    } finally {
      loading.value = false
    }
  }

  async function connect(portName?: string, options: SerialConnectOptions = {}) {
    if (exclusiveOwner.value) throw new Error(`串口正在由${exclusiveOwner.value}独占`)
    const target = portName || selectedPort.value
    if (!target) return

    errorMsg.value = ''
    loading.value = true
    try {
      config.value.path = target
      await openPort(
        {
          path: target,
          baudRate: config.value.baudRate,
          dataBits: config.value.dataBits,
          stopBits: config.value.stopBits,
          parity: config.value.parity,
          flowControl: config.value.flowControl,
        },
        (chunks: IoChunk[]) => {
          let chunkText = ''
          for (const chunk of chunks) {
            rxBytes.value += chunk.payload.length
            const rawPayload = new Uint8Array(chunk.payload)
            // 在文本解码前分发原始帧；协议消费者可以处理分片到达的数据。
            const suppressText = Array.from(chunkListenerOptions.values()).some(
              (options) => options.suppressText
            )
            for (const listener of chunkListeners.values()) {
              try {
                listener(rawPayload, chunk)
              } catch (e) {
                console.error('Chunk listener error:', e)
              }
            }
            if (suppressText) continue
            const text = decoder.decode(new Uint8Array(chunk.payload), { stream: true })
            if (text) {
              chunkText += text
            }
          }

          if (chunkText) {
            lineBuffer += chunkText
            if (flushTimer) clearTimeout(flushTimer)

            const lines = lineBuffer.split('\n')
            if (lines.length > 1) {
              lineBuffer = lines.pop() || ''
              for (const line of lines) {
                const cleaned = cleanAnsiText(line)
                if (cleaned) {
                  appendLog('rx', cleaned)
                  // Broadcast to registered component listeners
                  for (const listener of lineListeners.values()) {
                    try {
                      listener(cleaned)
                    } catch (e) {
                      console.error('Line listener error:', e)
                    }
                  }
                }
              }
            }

            // Residual non-newline prompt handling
            if (lineBuffer.length > 0) {
              if (lineBuffer.length > 1024) {
                flushLineBuffer()
              } else {
                flushTimer = window.setTimeout(flushLineBuffer, 80)
              }
            }
          }
        }
      )
      connectedPort.value = target
      lineBuffer = ''
      if (!options.preserveSession) {
        logs.value = []
        rxBytes.value = 0
        txBytes.value = 0
      }
      appendLog(
        'rx',
        `=== ${options.preserveSession ? '已恢复打开' : '已成功打开'}串口 ${target} (${formatSerialConfig(config.value)}) ===`
      )
    } catch (err: any) {
      errorMsg.value = `打开串口失败: ${String(err)}`
      connectedPort.value = null
      throw err
    } finally {
      loading.value = false
    }
  }

  async function disconnect() {
    if (exclusiveOwner.value) throw new Error(`串口正在由${exclusiveOwner.value}独占，暂不能断开`)
    if (!connectedPort.value) return
    const target = connectedPort.value
    loading.value = true
    errorMsg.value = ''
    let recordingError = ''
    try {
      if (isRecording.value) {
        try {
          await stopRecording(target)
        } catch (err: any) {
          recordingError = `停止录制失败: ${String(err)}`
        }
        isRecording.value = false
      }
      await closePort(target)
      appendLog('rx', `=== 已关闭串口 ${target} ===`)
      connectedPort.value = null
      if (recordingError) errorMsg.value = `${recordingError}；串口已继续关闭`
    } catch (err: any) {
      errorMsg.value = `关闭串口失败: ${String(err)}`
    } finally {
      loading.value = false
    }
  }

  async function toggleConnection() {
    if (connectedPort.value) {
      await disconnect()
    } else {
      await connect()
    }
  }

  async function sendRaw(
    text: string,
    options: {
      isHex?: boolean
      addCR?: boolean
      addLF?: boolean
      exactBytes?: boolean
      logText?: string
      lease?: symbol
    } = {}
  ): Promise<void> {
    if (exclusiveToken && options.lease !== exclusiveToken) throw new Error(`串口正在由${exclusiveOwner.value}独占`)
    if (!connectedPort.value || !text) return

    let payload: number[] = []
    let echoText = text

    if (options.isHex) {
      const hexStr = text.replace(/\s/g, '')
      for (let i = 0; i < hexStr.length; i += 2) {
        payload.push(parseInt(hexStr.substring(i, i + 2), 16))
      }
      echoText = payload.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')
    } else {
      let str = text
      if (!options.exactBytes) {
        if (options.addCR ?? true) str += '\r'
        if (options.addLF ?? true) str += '\n'
      }
      payload = Array.from(new TextEncoder().encode(str))
      echoText = text.replace(/\r?\n$/, '')
    }

    if (options.logText !== undefined) echoText = options.logText

    writesInFlight++
    try {
      await writePort(connectedPort.value, payload)
      txBytes.value += payload.length
      appendLog('tx', redactSensitiveTxText(echoText))
    } catch (err: any) {
      const detail = String(err)
      errorMsg.value = `发送失败: ${detail}`
      if (/已断开|未连接|后台任务已退出|串口(?:读取|写入)失败|设备可能已断开|channel closed/i.test(detail)) {
        appendLog('rx', `=== 串口连接已失效：${detail} ===`)
        connectedPort.value = null
        isRecording.value = false
      }
      throw err
    } finally {
      writesInFlight--
    }
  }

  /** Lease covers OTA TX and the reboot quiet interval; callers release it in finally. */
  function acquireExclusive(owner: string) {
    if (!connectedPort.value || loading.value || writesInFlight || exclusiveToken) {
      throw new Error('串口未就绪或仍有操作正在进行，请等待后重试')
    }
    const token = Symbol(owner)
    const path = connectedPort.value
    exclusiveToken = token
    exclusiveOwner.value = owner
    return {
      send: (wire: string) => {
        if (exclusiveToken !== token || connectedPort.value !== path) return Promise.reject(new Error('OTA 串口租约或目标已失效'))
        return sendRaw(wire, { exactBytes: true, lease: token })
      },
      release() {
        if (exclusiveToken === token) { exclusiveToken = null; exclusiveOwner.value = '' }
      },
    }
  }

  async function toggleDtr() {
    if (exclusiveOwner.value) return
    if (!connectedPort.value) return
    try {
      dtrState.value = !dtrState.value
      await setDtr(connectedPort.value, dtrState.value)
    } catch (err: any) {
      dtrState.value = !dtrState.value
      errorMsg.value = `切换 DTR 失败: ${String(err)}`
    }
  }

  async function toggleRts() {
    if (exclusiveOwner.value) return
    if (!connectedPort.value) return
    try {
      rtsState.value = !rtsState.value
      await setRts(connectedPort.value, rtsState.value)
    } catch (err: any) {
      rtsState.value = !rtsState.value
      errorMsg.value = `切换 RTS 失败: ${String(err)}`
    }
  }

  function clearLogs() {
    logs.value = []
  }

  function persistConfig() {
    if (typeof localStorage === 'undefined') return
    const { baudRate, dataBits, stopBits, parity, flowControl } = config.value
    localStorage.setItem(
      SERIAL_CONFIG_STORAGE_KEY,
      JSON.stringify({ baudRate, dataBits, stopBits, parity, flowControl })
    )
  }

  return {
    ports,
    loading,
    errorMsg,
    selectedPort,
    connectedPort,
    exclusiveOwner,
    acquireExclusive,
    logs,
    rxBytes,
    txBytes,
    dtrState,
    rtsState,
    isRecording,
    config,
    refreshPorts,
    connect,
    disconnect,
    toggleConnection,
    sendRaw,
    toggleDtr,
    toggleRts,
    clearLogs,
    persistConfig,
    registerLineListener,
    unregisterLineListener,
    registerChunkListener,
    unregisterChunkListener,
  }
})
