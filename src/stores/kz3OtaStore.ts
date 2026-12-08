import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useSerialStore } from './serialStore'
import { useKz3MaintenanceStore } from './kz3MaintenanceStore'
import { KZ3_UART_CONFIG } from '../utils/kz3UartProtocol'
import { inspectKz3OtaPackage, type Kz3OtaPackage } from '../utils/kz3OtaPackage'
import {
  createOtaUartTransport, Kz3OtaClient, OtaNotRunning, OtaUncertain,
  otaCompatibilityError, type OtaDevice, type OtaProgress,
} from '../utils/kz3OtaProtocol'

export const useKz3OtaStore = defineStore('kz3Ota', () => {
  const serial = useSerialStore()
  const maintenance = useKz3MaintenanceStore()
  const selectedName = ref('')
  const pkg = shallowRef<Kz3OtaPackage | null>(null)
  const device = shallowRef<OtaDevice | null>(null)
  const devicePort = ref('')
  const busy = ref(false)
  const activity = ref<'query' | 'upload' | ''>('')
  const inspectingFile = ref(false)
  const error = ref('')
  const outcome = ref<'idle' | 'running' | 'installed' | 'not_running' | 'unknown' | 'failed'>('idle')
  const progress = ref<OtaProgress>({ stage: 'checking', percent: 0, message: '请选择工程 BIN 并查询目标设备' })
  const records = ref<Array<{ time: string; stage: string; message: string }>>([])
  let binary: Uint8Array | null = null

  watch(() => serial.connectedPort, () => { device.value = null; devicePort.value = '' }, { flush: 'sync' })

  const portReady = computed(() => serial.connectedPort &&
    serial.config.baudRate === KZ3_UART_CONFIG.baudRate && serial.config.dataBits === KZ3_UART_CONFIG.dataBits &&
    serial.config.stopBits === KZ3_UART_CONFIG.stopBits && serial.config.parity === KZ3_UART_CONFIG.parity &&
    serial.config.flowControl === KZ3_UART_CONFIG.flowControl)
  const disabledReason = computed(() => {
    if (busy.value || inspectingFile.value || maintenance.isBusy) return '请等待当前操作完成'
    if (!portReady.value) return '请先连接 UART1，使用 115200 8N1、无流控'
    if (!pkg.value) return '请选择通过文件检查的工程签名 BIN'
    if (!device.value || devicePort.value !== serial.connectedPort) return '请先查询并核对当前串口设备'
    const incompatible = otaCompatibilityError(device.value.info, pkg.value)
    if (incompatible) return incompatible
    if (device.value.status.state !== 0 || ![0, 1].includes(Number(device.value.status.phase))) return '设备已有升级或恢复事务，请先查询处理'
    return ''
  })

  function report(value: OtaProgress) {
    progress.value = value
    records.value.push({ time: new Date().toISOString(), stage: value.stage, message: value.message })
    if (records.value.length > 300) records.value.splice(0, records.value.length - 300)
  }

  async function selectFile(file: File) {
    if (busy.value || inspectingFile.value) return
    inspectingFile.value = true
    pkg.value = null
    binary = null
    selectedName.value = file.name
    error.value = ''
    outcome.value = 'idle'
    records.value = []
    progress.value = { stage: 'checking', percent: 0, message: '正在检查工程文件' }
    try {
      if (!/\.bin$/i.test(file.name) || file.name.endsWith('.unsigned.bin')) throw new Error('请选择已签名的工程 .bin 文件')
      // Local memory bound only; the real device slot capacity is checked separately from info.
      if (file.size > 16 * 1024 * 1024) throw new Error('文件超过 16 MiB 本地读取上限，请选择工程签名 BIN')
      const bytes = new Uint8Array(await file.arrayBuffer())
      pkg.value = await inspectKz3OtaPackage(bytes)
      binary = bytes
      report({ stage: 'checking', percent: 0, message: '文件结构与 SHA-256 检查通过，签名由设备在安装前验证' })
    } catch (caught) {
      error.value = caught instanceof Error ? caught.message : String(caught)
      progress.value = { stage: 'checking', percent: 0, message: '文件检查未通过，请重新选择工程签名 BIN' }
    } finally {
      inspectingFile.value = false
    }
  }

  async function withClient(kind: 'query' | 'upload', action: (client: Kz3OtaClient) => Promise<void>) {
    if (busy.value || maintenance.isBusy || !portReady.value) throw new Error('请先等待串口操作结束，并使用 115200 8N1 连接 UART1')
    const lease = serial.acquireExclusive('程序 OTA')
    const uart = createOtaUartTransport(lease.send)
    const path = serial.connectedPort as string
    const expectedSn = devicePort.value === path ? String(device.value?.info.sn || '') : ''
    busy.value = true
    activity.value = kind
    error.value = ''
    serial.registerChunkListener('kz3-ota', uart.feed)
    try {
      await action(new Kz3OtaClient(uart.transport, { expectedSn, progress: report }))
    } catch (caught) {
      error.value = caught instanceof Error ? caught.message : String(caught)
      outcome.value = caught instanceof OtaNotRunning ? 'not_running' : caught instanceof OtaUncertain ? 'unknown' : 'failed'
      device.value = caught instanceof OtaNotRunning ? caught.device || null : null
      devicePort.value = device.value ? path : ''
      records.value.push({ time: new Date().toISOString(), stage: outcome.value, message: error.value })
    } finally {
      uart.dispose()
      serial.unregisterChunkListener('kz3-ota')
      lease.release()
      busy.value = false
      activity.value = ''
    }
  }

  async function queryDevice() {
    if (busy.value || maintenance.isBusy) throw new Error('请等待当前操作完成')
    device.value = null
    devicePort.value = ''
    await withClient('query', async (client) => {
      const current = await client.inspectDevice()
      device.value = current
      devicePort.value = serial.connectedPort || ''
      records.value.push({ time: new Date().toISOString(), stage: 'query', message: `设备 ${current.info.sn}：phase=${current.status.phase}, state=${current.status.state}, run_error=${current.status.run_error ?? '未提供'}` })
    })
  }

  async function start() {
    if (disabledReason.value || !binary || !pkg.value) throw new Error(disabledReason.value || '工程文件未就绪')
    const selectedBytes = binary
    const selectedPackage = pkg.value
    outcome.value = 'idle'
    await withClient('upload', async (client) => {
      const current = await client.upload(selectedBytes, selectedPackage)
      device.value = current
      devicePort.value = serial.connectedPort || ''
      outcome.value = current.info.auto_run_after_ota === 1 ? 'running' : 'installed'
    })
  }

  function exportSession() {
    return { file: selectedName.value, package: pkg.value, port: devicePort.value, device: device.value,
      outcome: outcome.value, progress: progress.value, error: error.value, records: records.value }
  }

  return { selectedName, pkg, device, devicePort, busy, activity, inspectingFile, error, outcome, progress,
    records, disabledReason, selectFile, queryDevice, start, exportSession }
})
