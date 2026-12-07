import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import {
  flashCancel,
  flashInspectImage,
  flashListProductProfiles,
  flashProbeTarget,
  flashProbeTool,
  flashStart,
} from '../api/flashApi'
import type {
  FlashImageInspection,
  FlashLogEntry,
  FlashProductProfile,
  FlashProgressEvent,
  FlashTargetInfo,
  FlashToolInfo,
} from '../types/flash'

const CLI_PATH_STORAGE_KEY = 'np_tools_flash_cli_path'
const DEFAULT_PROFILE_ID = 'sjzdv3_f411'
export const KZ3_BASE_PROFILE_ID = 'kz3_f427_app'
export const KZ3_BOOTLOADER_PROFILE_ID = 'kz3_f427_bootloader'

function loadPersistedCliPath(): string {
  if (typeof localStorage === 'undefined') return ''
  return localStorage.getItem(CLI_PATH_STORAGE_KEY) || ''
}

function parseLogType(text: string): FlashLogEntry['type'] {
  const lower = text.toLowerCase()
  if (text.startsWith('>') || text.startsWith('$') || text.startsWith('[产线流水线]')) {
    return 'cmd'
  }
  if (
    lower.includes('error') ||
    lower.includes('st-link error') ||
    lower.includes('failed') ||
    text.includes('失败') ||
    text.includes('错误')
  ) {
    return 'error'
  }
  if (
    lower.includes('download verified successfully') ||
    lower.includes('application is running') ||
    lower.includes('complete') ||
    text.includes('成功')
  ) {
    return 'success'
  }
  if (lower.includes('warn') || text.includes('警告') || text.includes('取消')) {
    return 'warn'
  }
  if (
    text.includes('STM32CubeProgrammer') ||
    text.includes('ST-LINK Probe') ||
    text.startsWith('===') ||
    text.startsWith('---')
  ) {
    return 'header'
  }
  return 'info'
}

function cleanLogText(raw: string): string {
  if (!raw) return ''
  return raw
    // Remove ANSI escape sequences
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    // Remove non-printable control chars except tab
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    // Clean progress bar chars
    .replace(/\[[=\->\s#█▒░▓■□\.\+\u{FFFD}]*\]\s*(\d+%)/u, '正在传输固件数据进度: $1')
    .trim()
}

export const useFlashStore = defineStore('flash', () => {
  const toolInfo = ref<FlashToolInfo>({
    isAvailable: false,
    probes: [],
  })

  const customCliPath = ref(loadPersistedCliPath())
  const productProfiles = ref<FlashProductProfile[]>([])
  const selectedProfileId = ref(DEFAULT_PROFILE_ID)
  const selectedHexPath = ref('')
  const selectedProbeSn = ref('')
  const imageInspection = ref<FlashImageInspection | null>(null)
  const targetInfo = ref<FlashTargetInfo | null>(null)
  const isInspectingImage = ref(false)
  const isProbingTarget = ref(false)
  const isFlashing = ref(false)
  const progress = ref<FlashProgressEvent>({
    state: 'idle',
    percent: 0,
    message: '等待准备烧录...',
    isTerminal: true,
  })
  const flashLogs = ref<FlashLogEntry[]>([])
  const isProbing = ref(false)
  const errorMsg = ref('')

  const selectedProfile = computed(() =>
    productProfiles.value.find((profile) => profile.id === selectedProfileId.value)
  )
  const isBootloader = computed(() => selectedProfileId.value === KZ3_BOOTLOADER_PROFILE_ID)
  const isControllerProfile = computed(
    () => isBootloader.value || selectedProfileId.value === KZ3_BASE_PROFILE_ID
  )
  const selectedProductId = computed({
    get: () => isBootloader.value ? KZ3_BASE_PROFILE_ID : selectedProfileId.value,
    set: (profileId: string) => { selectedProfileId.value = profileId },
  })
  const isImageValidated = computed(
    () => imageInspection.value?.validated === true &&
      imageInspection.value.profileId === selectedProfileId.value &&
      imageInspection.value.filePath === selectedHexPath.value
  )
  const startDisabledReason = computed(() => {
    if (!toolInfo.value.isAvailable || !toolInfo.value.cliPath) return '请先检测并配置 STM32CubeProgrammer 工具。'
    if (!selectedProfile.value) return '请先选择产品烧录档案。'
    if (!selectedHexPath.value) return '请先选择需要烧录的 HEX 文件。'
    if (!isImageValidated.value) return '请先点击“校验镜像”，通过后可开始烧录。'
    if (isBootloader.value && !selectedProbeSn.value.trim()) {
      return toolInfo.value.probes.length === 0
        ? '尚未识别到 ST-Link 探针，请点击“重新检测探针与工具”。'
        : '请选择本次烧录使用的 ST-Link 探针。'
    }
    return ''
  })
  const canStartFlashing = computed(() => startDisabledReason.value === '')

  let logIdSeq = 0

  // Base 与 Bootloader 使用不同分区，切换任务必须重新选择并审查镜像。
  watch(selectedProfileId, () => {
    selectedHexPath.value = ''
  }, { flush: 'sync' })

  watch([selectedHexPath, selectedProfileId], () => {
    imageInspection.value = null
    targetInfo.value = null
    if (!isFlashing.value) {
      errorMsg.value = ''
      progress.value = { state: 'idle', percent: 0, message: '等待准备烧录...', isTerminal: true }
    }
  }, { flush: 'sync' })

  watch([selectedProbeSn, () => toolInfo.value.cliPath], () => {
    targetInfo.value = null
    if (!isFlashing.value) {
      progress.value = { state: 'idle', percent: 0, message: '等待准备烧录...', isTerminal: true }
    }
  }, { flush: 'sync' })

  function addLog(text: string, forceType?: FlashLogEntry['type']) {
    const cleaned = cleanLogText(text)
    if (!cleaned) return
    const now = new Date()
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
    const type = forceType || parseLogType(cleaned)
    flashLogs.value.push({
      id: ++logIdSeq,
      time,
      text: cleaned,
      type,
    })
  }

  async function probeTool(customPath?: string) {
    isProbing.value = true
    errorMsg.value = ''
    try {
      const info = await flashProbeTool(customPath || customCliPath.value || undefined)
      toolInfo.value = info
      if (!info.probes.some((probe) => probe.serialNumber === selectedProbeSn.value)) {
        // 唯一探针可自动选中；多探针由操作员选择，拔出后不保留旧目标。
        selectedProbeSn.value = info.probes.length === 1 ? info.probes[0].serialNumber : ''
      }
    } catch (e: any) {
      errorMsg.value = `探测烧录工具失败: ${e}`
    } finally {
      isProbing.value = false
    }
  }

  async function loadProductProfiles() {
    try {
      const profiles = await flashListProductProfiles()
      productProfiles.value = profiles
      if (!profiles.some((profile) => profile.id === selectedProfileId.value)) {
        selectedProfileId.value = profiles[0]?.id || ''
      }
    } catch (e: any) {
      errorMsg.value = `读取烧录产品档案失败: ${e}`
    }
  }

  async function inspectSelectedImage(): Promise<FlashImageInspection | null> {
    if (!selectedProfileId.value) {
      errorMsg.value = '请先选择烧录产品档案！'
      return null
    }
    if (!selectedHexPath.value) {
      errorMsg.value = '请先选择带地址的 Intel HEX 固件文件！'
      return null
    }

    const profileId = selectedProfileId.value
    const hexPath = selectedHexPath.value
    isInspectingImage.value = true
    errorMsg.value = ''
    imageInspection.value = null
    try {
      const inspection = await flashInspectImage(profileId, hexPath)
      if (profileId !== selectedProfileId.value || hexPath !== selectedHexPath.value) return null
      imageInspection.value = inspection
      addLog(`[镜像审查] ${inspection.message}`, 'success')
      return inspection
    } catch (e: any) {
      if (profileId !== selectedProfileId.value || hexPath !== selectedHexPath.value) return null
      errorMsg.value = `镜像审查未通过: ${e}`
      addLog(`[镜像审查] 拒绝：${e}`, 'error')
      return null
    } finally {
      isInspectingImage.value = false
    }
  }

  async function probeSelectedTarget(): Promise<FlashTargetInfo | null> {
    if (!toolInfo.value.cliPath) {
      errorMsg.value = '未找到 STM32_Programmer_CLI 工具，请先完成工具检测！'
      return null
    }
    if (!selectedProfileId.value) {
      errorMsg.value = '请先选择烧录产品档案！'
      return null
    }

    const cliPath = toolInfo.value.cliPath
    const profileId = selectedProfileId.value
    const probeSn = selectedProbeSn.value
    const isCurrentTarget = () => cliPath === toolInfo.value.cliPath &&
      profileId === selectedProfileId.value && probeSn === selectedProbeSn.value
    isProbingTarget.value = true
    errorMsg.value = ''
    targetInfo.value = null
    try {
      const target = await flashProbeTarget(cliPath, profileId, probeSn || undefined)
      if (!isCurrentTarget()) return null
      targetInfo.value = target
      addLog(`[目标核验] ${target.message}`, target.isCompatible ? 'success' : 'error')
      if (!target.isCompatible) {
        errorMsg.value = target.message
      }
      return target
    } catch (e: any) {
      if (!isCurrentTarget()) return null
      errorMsg.value = `目标 MCU 核验失败: ${e}`
      addLog(`[目标核验] 失败：${e}`, 'error')
      return null
    } finally {
      isProbingTarget.value = false
    }
  }

  let cancelRequested = false
  let backendStarted = false

  async function startFlashing(bootloaderConfirmed = false) {
    if (isFlashing.value || isInspectingImage.value || isProbingTarget.value || isProbing.value) return
    if (!toolInfo.value.isAvailable || !toolInfo.value.cliPath) {
      errorMsg.value = '未找到 STM32_Programmer_CLI 工具，请在设置中配置有效路径！'
      return
    }
    if (!selectedHexPath.value) {
      errorMsg.value = '请先选择需要烧录的 Intel HEX 固件文件！'
      return
    }
    if (!selectedProfile.value) {
      errorMsg.value = '请先选择烧录产品档案！'
      return
    }
    if (isBootloader.value && !bootloaderConfirmed) {
      errorMsg.value = '烧录 Bootloader 将覆盖引导区，请先确认本次操作。'
      return
    }

    if (isBootloader.value && !selectedProbeSn.value.trim()) {
      errorMsg.value = '烧录 Bootloader 必须选择具体的 ST-Link 探针。'
      return
    }

    const request = {
      cliPath: toolInfo.value.cliPath,
      profileId: selectedProfileId.value,
      hexPath: selectedHexPath.value,
      probeSn: selectedProbeSn.value,
    }
    const checkRequest = () => {
      if (cancelRequested) throw new Error('用户已取消烧录任务')
      if (request.cliPath !== toolInfo.value.cliPath || request.profileId !== selectedProfileId.value ||
          request.hexPath !== selectedHexPath.value || request.probeSn !== selectedProbeSn.value) {
        throw new Error('烧录参数已变化，请重新审查并确认')
      }
    }

    isFlashing.value = true
    cancelRequested = false
    errorMsg.value = ''
    flashLogs.value = []
    logIdSeq = 0
    progress.value = {
      state: 'probing', percent: 0, message: '正在审查镜像并核验目标 MCU...', isTerminal: false,
    }
    addLog(`正在启动 ${selectedProfile.value.label} · ${selectedProfile.value.imageKind} 的 SWD 烧录任务 (Write + Verify)...`, 'cmd')

    try {
      const inspection = await inspectSelectedImage()
      checkRequest()
      if (!inspection?.validated) throw new Error(errorMsg.value || '镜像审查未通过')
      const target = await probeSelectedTarget()
      checkRequest()
      if (!target?.isCompatible) throw new Error(errorMsg.value || '目标 MCU 核验未通过')

      backendStarted = true
      await flashStart(
        request.cliPath,
        request.profileId,
        request.hexPath,
        request.probeSn || undefined,
        (event) => {
          progress.value = event
          addLog(event.message)
        },
        bootloaderConfirmed
      )
    } catch (e: any) {
      errorMsg.value = `烧录执行异常: ${e}`
      addLog(errorMsg.value, 'error')
      progress.value = {
        state: 'error', percent: progress.value.percent, message: errorMsg.value, isTerminal: true,
      }
    } finally {
      backendStarted = false
      isFlashing.value = false
    }
  }

  async function cancelFlashing() {
    if (!isFlashing.value || cancelRequested) return
    cancelRequested = true
    addLog('用户已下发取消指令，等待当前任务退出', 'warn')
    try {
      if (backendStarted) await flashCancel()
    } catch (e: any) {
      errorMsg.value = `取消异常: ${e}`
      addLog(errorMsg.value, 'error')
    }
  }

  function clearLogs() {
    flashLogs.value = []
  }

  function persistCustomCliPath() {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(CLI_PATH_STORAGE_KEY, customCliPath.value)
  }

  return {
    toolInfo,
    customCliPath,
    productProfiles,
    selectedProfileId,
    selectedProfile,
    selectedProductId,
    isControllerProfile,
    isBootloader,
    selectedHexPath,
    selectedProbeSn,
    imageInspection,
    targetInfo,
    isInspectingImage,
    isProbingTarget,
    isImageValidated,
    canStartFlashing,
    startDisabledReason,
    isFlashing,
    progress,
    flashLogs,
    isProbing,
    errorMsg,
    addLog,
    probeTool,
    loadProductProfiles,
    inspectSelectedImage,
    probeSelectedTarget,
    startFlashing,
    cancelFlashing,
    clearLogs,
    persistCustomCliPath,
  }
})
