<script setup lang="ts">
import { computed, ref } from 'vue'
import { AlertTriangle, CheckCircle2, FileUp, RefreshCw, Upload } from 'lucide-vue-next'
import ConfirmModal from '../common/ConfirmModal.vue'
import { useKz3OtaStore } from '../../stores/kz3OtaStore'
import { useSerialStore } from '../../stores/serialStore'
import { useKz3MaintenanceStore } from '../../stores/kz3MaintenanceStore'
import { otaStartError } from '../../utils/kz3OtaProtocol'

const ota = useKz3OtaStore()
const serial = useSerialStore()
const maintenance = useKz3MaintenanceStore()
const confirmMessage = ref('')
const actionError = ref('')
const resultLabels = { idle: '等待操作', running: '升级成功 · 运行中', installed: '已安装 · 请复核运行',
  not_running: '已安装 · 未运行', unknown: '结果待确认', failed: '操作未完成' }
const phaseLabels: Record<number, string> = { 0: '尚未安装', 1: '已确认', 2: '备份中', 3: '安装已提交',
  4: '安装中', 5: '已启动，待确认', 6: '恢复中', 7: '恢复已启动，待确认', 8: '恢复失败' }
const deviceCurrent = computed(() => ota.device && ota.devicePort === serial.connectedPort)
const recoveryReady = computed(() => deviceCurrent.value && ota.device?.status.phase === 8 && !otaStartError(ota.device.status))
const displayedError = computed(() => actionError.value || ota.error)

async function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) { actionError.value = ''; await ota.selectFile(file) }
}

async function queryDevice() {
  actionError.value = ''
  try { await ota.queryDevice() } catch (error) { actionError.value = String(error) }
}

function requestStart() {
  if (ota.disabledReason || !ota.pkg || !ota.device) return
  confirmMessage.value = `串口：${serial.connectedPort}\n设备 SN：${ota.device.info.sn}\n工程：${ota.pkg.projectId}\n版本：${ota.pkg.projectVersion} · R${ota.pkg.revision}\n文件：${ota.selectedName}\n\n升级会停止当前工程并重启设备。设备支持时自动恢复工程运行，请确认现场具备停机条件并保持供电。`
}

async function confirmStart() {
  confirmMessage.value = ''
  actionError.value = ''
  try { await ota.start() } catch (error) { actionError.value = String(error) }
}
</script>

<template>
  <section class="ota-panel" :aria-busy="ota.busy || ota.inspectingFile">
    <div class="ota-heading">
      <div><span class="ota-kicker">KZ3 · UART1 PROGRAM UPDATE</span><h2>程序 OTA</h2><p>选择工程签名 BIN，通过当前串口更新控制程序。</p></div>
      <span class="ota-badge" :class="{ success: ota.outcome === 'running' }">{{ ota.busy ? '正在执行' : resultLabels[ota.outcome] }}</span>
    </div>

    <div class="ota-grid">
      <div class="ota-card">
        <h3><FileUp :size="16" aria-hidden="true" /> 1. 选择工程文件</h3>
        <label class="file-field"><span>已签名的工程 BIN</span><span class="file-picker" :class="{ disabled: ota.busy || ota.inspectingFile }"><input type="file" accept=".bin" :disabled="ota.busy || ota.inspectingFile" @change="chooseFile" /><FileUp :size="14" aria-hidden="true" /> 选择 BIN 文件</span></label>
        <p class="file-name">{{ ota.inspectingFile ? '正在检查文件…' : ota.selectedName || '尚未选择文件' }}</p>
        <dl v-if="ota.pkg" class="ota-fields">
          <div><dt>工程</dt><dd>{{ ota.pkg.projectId }}</dd></div>
          <div><dt>版本 / 修订</dt><dd>{{ ota.pkg.projectVersion }} / R{{ ota.pkg.revision }}</dd></div>
          <div><dt>包大小</dt><dd>{{ ota.pkg.size.toLocaleString() }} B</dd></div>
          <div><dt>文件检查</dt><dd class="good">结构与 SHA-256 通过</dd></div>
        </dl>
        <p class="ota-hint">使用 Release 交付目录中的工程签名 BIN。设备将在安装前验签；Base、Bootloader 和未签名文件不能用于此处。</p>
      </div>

      <div class="ota-card target-card">
        <div class="target-heading"><h3>2. 核对目标设备</h3><button class="ota-button" :disabled="!serial.connectedPort || maintenance.isBusy || ota.busy" @click="queryDevice"><RefreshCw :size="13" aria-hidden="true" /> 查询设备</button></div>
        <dl class="ota-fields">
          <div><dt>当前串口</dt><dd>{{ serial.connectedPort || '未连接' }}</dd></div>
          <div><dt>设备 SN</dt><dd>{{ deviceCurrent ? ota.device?.info.sn : '请先查询设备' }}</dd></div>
          <div><dt>Base 版本</dt><dd>{{ deviceCurrent ? ota.device?.info.base_version : '—' }}</dd></div>
          <div><dt>当前工程</dt><dd>{{ deviceCurrent ? (ota.device?.identity.project_id || '未安装工程') : '—' }}</dd></div>
          <div><dt>当前版本</dt><dd>{{ deviceCurrent && ota.device?.identity.present ? `${ota.device.identity.project_version} / R${ota.device.identity.revision}` : '—' }}</dd></div>
          <div><dt>安装状态</dt><dd>{{ recoveryReady ? '待安装 / 可重装' : deviceCurrent ? (phaseLabels[Number(ota.device?.status.phase)] || `阶段 ${ota.device?.status.phase}`) : '—' }}</dd></div>
          <div v-if="deviceCurrent"><dt>运行状态</dt><dd>{{ ota.device?.status.project_state === 2 ? '运行中' : ota.device?.status.project_state === 1 ? '停止' : '未确认' }} · run_error={{ ota.device?.status.run_error ?? '未提供' }}</dd></div>
        </dl>
      </div>
    </div>

    <div class="ota-card ota-action">
      <div class="target-heading"><h3>3. 烧录与确认</h3><strong>{{ ota.progress.percent }}%</strong></div>
      <progress :value="ota.progress.percent" max="100" aria-label="OTA 总体进度" />
      <p class="progress-message" role="status" aria-live="polite">{{ ota.progress.message }}</p>
      <ol class="ota-steps" aria-label="OTA 升级步骤"><li>核对设备</li><li>传输 BIN</li><li>设备验签</li><li>激活安装</li><li>回读确认</li></ol>
      <p v-if="ota.busy" class="ota-hint">{{ ota.activity === 'query' ? '正在读取设备信息，请稍候。' : '正在独占 UART1，查询、重启、断开及 DTR / RTS 操作已锁定。请保持供电并等待最终结果。' }}</p>
      <p v-else-if="ota.disabledReason" class="ota-hint">{{ ota.disabledReason }}</p>
      <p v-else-if="recoveryReady" class="ota-hint" role="status">当前可重新安装工程；请确认现场具备停机条件后点击“开始烧录 OTA”。</p>
      <div v-if="displayedError" class="ota-error" role="alert"><AlertTriangle :size="16" aria-hidden="true" /><span>{{ displayedError }}</span></div>
      <div v-if="ota.outcome === 'running'" class="ota-success" role="status"><CheckCircle2 :size="16" aria-hidden="true" /> 工程身份匹配，运行状态正常，扫描序号持续推进。</div>
      <button class="ota-button primary" :disabled="Boolean(ota.disabledReason)" @click="requestStart"><Upload :size="15" aria-hidden="true" /> {{ ota.busy ? (ota.activity === 'query' ? '正在查询…' : '正在烧录…') : '开始烧录 OTA' }}</button>
    </div>

    <details class="ota-details"><summary>升级记录与包摘要（{{ ota.records.length }}）</summary><code v-if="ota.pkg" class="package-hash">BIN SHA-256：{{ ota.pkg.packageId }}</code><div class="ota-log"><p v-for="(record, index) in ota.records" :key="index"><time>{{ new Date(record.time).toLocaleTimeString('zh-CN', { hour12: false }) }}</time> {{ record.message }}</p><p v-if="!ota.records.length">尚无升级记录。可使用页头“导出记录”保存本次会话。</p></div></details>

    <ConfirmModal :visible="Boolean(confirmMessage)" title="确认烧录工程 OTA" :message="confirmMessage" danger-level="high" confirm-text="确认烧录" @confirm="confirmStart" @cancel="confirmMessage = ''" />
  </section>
</template>

<style scoped>
.ota-panel { color: var(--text-main, #17212b); font-size: 12px; }
.ota-heading, .target-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ota-heading { margin-bottom: 14px; }
.ota-kicker { color: var(--text-muted, #40515f); font: 700 9px var(--font-mono); letter-spacing: .1em; }
h2 { margin: 4px 0; font-size: 17px; }
h3 { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; }
p { margin: 5px 0; line-height: 1.6; }
.ota-heading p, .ota-hint { color: var(--text-muted, #40515f); }
.ota-badge { flex-shrink: 0; padding: 5px 8px; border: 1px solid var(--border, #b9c5cf); border-radius: 4px; font-size: 11px; }
.ota-badge.success, .good { color: var(--color-success, #176b45); }
.ota-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ota-card { min-width: 0; padding: 14px; border: 1px solid var(--border, #b9c5cf); border-radius: 5px; background: var(--bg-panel, #fff); }
.target-card { background: var(--color-surface-2, #f7f9fb); }
.file-field { display: flex; flex-direction: column; gap: 7px; margin-top: 15px; font-weight: 600; }
.file-picker { position: relative; display: inline-flex; align-items: center; align-self: flex-start; gap: 6px; min-height: 32px; padding: 5px 10px; border: 1px solid var(--border, #b9c5cf); border-radius: 4px; background: var(--color-surface-2, #f7f9fb); cursor: pointer; }
.file-picker input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
.file-picker:focus-within { outline: 2px solid var(--accent, #1769aa); outline-offset: 3px; }
.file-picker.disabled { opacity: .5; cursor: not-allowed; }
.file-name { overflow-wrap: anywhere; color: var(--accent, #1769aa); }
.ota-fields { margin: 12px 0; }
.ota-fields > div { display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--color-border-subtle, #d5dde4); }
dt { color: var(--text-muted, #40515f); }
dd { margin: 0; overflow-wrap: anywhere; font-family: var(--font-mono); }
.ota-hint { font-size: 11px; }
.ota-action { margin-top: 12px; }
progress { display: block; width: 100%; height: 10px; margin-top: 14px; accent-color: var(--accent, #1769aa); }
.progress-message { margin-top: 10px; }
.ota-steps { display: flex; flex-wrap: wrap; gap: 8px 22px; padding-left: 18px; margin: 12px 0; color: var(--text-muted, #40515f); font-size: 11px; }
.ota-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 30px; padding: 5px 10px; border: 1px solid var(--border, #b9c5cf); border-radius: 4px; background: var(--color-surface-2, #f7f9fb); color: var(--text-main, #17212b); cursor: pointer; font-size: 11px; font-weight: 700; }
.ota-button.primary { min-height: 36px; margin-top: 10px; background: var(--accent, #1769aa); color: #fff; border-color: var(--accent, #1769aa); }
.ota-button:hover:not(:disabled) { filter: brightness(.96); }
.ota-button:disabled { opacity: .5; cursor: not-allowed; }
.ota-button:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid var(--accent, #1769aa); outline-offset: 3px; }
.ota-error, .ota-success { display: flex; align-items: flex-start; gap: 7px; padding: 9px; margin: 10px 0; border-radius: 4px; }
.ota-error { color: #942a32; background: #fff1f2; border: 1px solid #d99ba0; }
.ota-success { color: #176b45; background: #edf8f2; border: 1px solid #9bcbb0; }
.ota-error svg, .ota-success svg { flex-shrink: 0; }
.ota-details { margin-top: 14px; border: 1px solid var(--border, #b9c5cf); border-radius: 5px; padding: 10px; }
summary { cursor: pointer; font-weight: 600; }
.package-hash { display: block; margin-top: 10px; overflow-wrap: anywhere; font-size: 10px; }
.ota-log { max-height: 190px; overflow-y: auto; font: 10px/1.6 var(--font-mono); }
.ota-log time { color: var(--text-muted, #40515f); }
@media (max-width: 1250px) { .ota-grid { grid-template-columns: 1fr; } }
</style>
