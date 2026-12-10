import type { Kz3OtaPackage } from './kz3OtaPackage'

export type OtaReply = Record<string, unknown>
export interface OtaTransport {
  exchange(request: OtaReply, timeoutMs: number): Promise<OtaReply>
}
export interface OtaDevice {
  info: OtaReply
  status: OtaReply
  identity: OtaReply
}
export interface OtaProgress {
  stage: 'checking' | 'preparing' | 'transferring' | 'verifying' | 'activating' | 'confirming' | 'complete'
  percent: number
  message: string
}
export class OtaTimeout extends Error {}
export class OtaUncertain extends Error {}
export class OtaNotRunning extends Error {
  constructor(public status: OtaReply, public device?: OtaDevice) {
    super(`工程已安装，但自动运行被阻止或取消（run_error=${status.run_error}）。请查询状态处理原因。`)
  }
}

const ZERO_ID = '0'.repeat(64)
const HOLD = 1
const CANDIDATE = 64
const ACTIVE = 128
const RUNTIME = ['project_loaded', 'project_state', 'scan_sequence', 'active_fault_flags', 'auto_run', 'run_error']

function uint(reply: OtaReply, name: string): number {
  const value = reply[name]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`OTA 回包字段无效：${name}`)
  }
  return value
}
function digest(reply: OtaReply, name: string) {
  if (typeof reply[name] !== 'string' || !/^[a-fA-F0-9]{64}$/.test(reply[name] as string)) {
    throw new Error(`OTA 回包摘要无效：${name}`)
  }
}
function label(reply: OtaReply, name: string, limit: number, empty = false) {
  const value = reply[name]
  if (typeof value !== 'string' || value.length > limit || (!empty && !value) || /[^\x21-\x7e]/.test(value)) {
    throw new Error(`OTA 回包文本无效：${name}`)
  }
}
function validateReply(reply: OtaReply) {
  uint(reply, 'code')
  if (reply.op === 'open') {
    for (const name of ['sid', 'next_seq', 'ttl_ms']) if (!uint(reply, name)) throw new Error('OTA 会话标识无效')
  } else if (reply.op === 'info') {
    if (uint(reply, 'query') === 0) {
      for (const name of ['channel', 'peer', 'base_api_version', 'base_api_size', 'layout_version',
        'capabilities', 'slot_size', 'block_size', 'json_limit', 'phase', 'flags', 'revision', 'ota_protocol', 'update_enabled']) uint(reply, name)
      if (reply.auto_run_after_ota !== undefined && ![0, 1].includes(uint(reply, 'auto_run_after_ota'))) throw new Error('自动运行能力无效')
      label(reply, 'sn', 16)
      label(reply, 'base_version', 32)
      label(reply, 'board_type', 32)
      digest(reply, 'contract')
    } else if (reply.query === 1) {
      if (![0, 1].includes(uint(reply, 'present'))) throw new Error('工程身份标识无效')
      uint(reply, 'revision')
      label(reply, 'project_id', 48, reply.present === 0)
      label(reply, 'project_version', 32, reply.present === 0)
      digest(reply, 'package_id')
      if (reply.present === 0 && (reply.project_id || reply.project_version || reply.revision || reply.package_id !== ZERO_ID)) {
        throw new Error('空工程身份回包不一致')
      }
    } else throw new Error('OTA info 查询类型无效')
  } else {
    for (const name of ['state', 'phase', 'flags', 'next_offset', 'progress', 'error']) uint(reply, name)
    for (const name of ['active', 'candidate', 'backup']) digest(reply, name)
    if (reply.last_error !== undefined) uint(reply, 'last_error')
    if (RUNTIME.some((name) => reply[name] !== undefined)) {
      for (const name of RUNTIME) uint(reply, name)
      if (Number(reply.project_loaded) > 1 || Number(reply.project_state) > 4 || Number(reply.auto_run) > 4 || Number(reply.run_error) > 9) {
        throw new Error('OTA 运行状态无效')
      }
    }
  }
}

function parseReply(json: string): OtaReply {
  // Current OTA replies are flat JSON objects. Scan tokens before JSON.parse so
  // duplicate keys (including escaped spellings) cannot silently replace identity fields.
  const tokens = json.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g) || []
  const keys = new Set<string>()
  for (let index = 0; index < tokens.length; index++) {
    if (index > 0 && ['{', '[', ']'].includes(tokens[index])) throw new Error('OTA 响应必须为扁平对象')
    if (tokens[index].startsWith('"') && tokens[index + 1] === ':') {
      const key = JSON.parse(tokens[index]) as string
      if (keys.has(key)) throw new Error('OTA 响应含重复字段')
      keys.add(key)
    }
  }
  const reply = JSON.parse(json)
  if (!reply || Array.isArray(reply) || typeof reply !== 'object') throw new Error('OTA 响应不是对象')
  return reply
}

export function otaCompatibilityError(info: OtaReply, pkg: Kz3OtaPackage): string {
  if (info.ota_protocol !== 2 || info.block_size !== 256 || info.json_limit !== 640) return '此底座不支持 OTA V2，请先更新配套 Base'
  if (info.update_enabled !== 1) return '设备未启用程序 OTA'
  if (info.contract !== pkg.contract || info.layout_version !== pkg.layoutVersion ||
    (Number(info.base_api_version) >>> 16) !== (pkg.baseApiVersion >>> 16) ||
    (Number(info.base_api_version) & 0xffff) < (pkg.baseApiVersion & 0xffff) ||
    Number(info.base_api_size) < pkg.baseApiSize || Number(info.slot_size) < pkg.size ||
    (pkg.capabilities & ~Number(info.capabilities)) !== 0) return '工程 BIN 与设备 Base 契约、版本、容量或能力不匹配'
  return ''
}

/** 与固件 IdlePhase/ProjectUpdate_Begin 对齐；界面与实际上传共用同一入口判断。 */
export function otaStartError(status: OtaReply): string {
  if (status.state === 0 && [0, 1, 8].includes(status.phase as number)) return ''
  // 空白/损坏升级记录会发布 phase=8、state=4。正常 begin 在安全停机后修复记录，
  // 不能将其误判为进行中的安装。其他 phase 的 state=4 仍可能是异步数据事务。
  if (status.phase === 8 && status.state === 4) return ''
  return '设备已有未结束的升级或恢复事务，请先查询处理；工具不会覆盖或取消现有任务'
}

export function otaCrc32(bytes: Uint8Array): string {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}

/** UART frame parser uses raw chunks: partial JSON must never be flushed by terminal idle timers. */
export function createOtaUartTransport(send: (wire: string) => Promise<void>) {
  let line = ''
  let discard = false
  let pending: { request: OtaReply; resolve: (reply: OtaReply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null
  const feed = (bytes: Uint8Array) => {
    for (const byte of bytes) {
      if (byte === 10) {
        if (!discard && line.startsWith('OTA,') && pending) {
          try {
            const reply = parseReply(line.slice(4).trim())
            const request = pending.request
            if (reply && reply.op === request.op && (request.sid === undefined ||
              (reply.sid === request.sid && reply.seq === request.seq))) {
              const current = pending
              pending = null
              clearTimeout(current.timer)
              current.resolve(reply)
            }
          } catch { /* Skip noisy/truncated lines; retry is bounded by the caller. */ }
        }
        line = ''
        discard = false
      } else if (!discard) {
        line += String.fromCharCode(byte)
        if (line.length > 645) { line = ''; discard = true }
      }
    }
  }
  const transport: OtaTransport = {
    exchange(request, timeoutMs) {
      if (pending) return Promise.reject(new Error('上一条 OTA 请求尚未完成'))
      const json = JSON.stringify(request)
      if (new TextEncoder().encode(json).length > 640) return Promise.reject(new Error('OTA JSON 超过 640 字节'))
      return new Promise((resolve, reject) => {
        const current = {
          request, resolve, reject,
          timer: setTimeout(() => {
            if (pending === current) { pending = null; reject(new OtaTimeout(`等待 ${request.op} 回包超时`)) }
          }, timeoutMs),
        }
        pending = current
        void send(`@OTA,${json}\r\n`).catch((error) => {
          if (pending === current) { pending = null; clearTimeout(current.timer); reject(error) }
        })
      })
    },
  }
  return {
    transport, feed,
    dispose() {
      if (pending) { clearTimeout(pending.timer); pending.reject(new OtaUncertain('OTA 串口会话已结束')); pending = null }
    },
  }
}

export class Kz3OtaClient {
  private sid = 0
  private seq = 0
  private sn = ''
  private progress: (value: OtaProgress) => void
  private sleep: (ms: number) => Promise<void>
  private now: () => number

  constructor(private transport: OtaTransport, options: {
    progress?: (value: OtaProgress) => void
    sleep?: (ms: number) => Promise<void>
    now?: () => number
    expectedSn?: string
  } = {}) {
    this.progress = options.progress || (() => {})
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.now = options.now || (() => performance.now())
    this.sn = options.expectedSn || ''
  }

  private report(stage: OtaProgress['stage'], percent: number, message: string) {
    this.progress({ stage, percent, message })
  }

  private async discovery(op: 'info' | 'status' | 'open', query = 0): Promise<OtaReply> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const reply = await this.transport.exchange(op === 'info' ? { op, flags: query } : { op }, 5000)
        if (reply.error === 'busy' || reply.code === 2) {
          if (attempt === 2) throw new Error('设备维护通道忙，请等待现有任务结束')
          await this.sleep(50)
          continue
        }
        if (reply.op !== op || reply.code !== 0) throw new Error(`设备拒绝 ${op}：code=${reply.code}, error=${reply.error}`)
        if (op === 'info' && reply.query !== query) throw new Error('OTA info 查询响应不匹配')
        if (op === 'info' && query === 0 && reply.ota_protocol !== 2) throw new Error('此底座不支持 OTA V2，请先更新配套 Base')
        validateReply(reply)
        if (op === 'info' && query === 0) {
          if (this.sn && this.sn !== reply.sn) throw new Error('设备 SN 已变化，请重新查询并核对目标')
          this.sn = reply.sn as string
          if (reply.ota_protocol !== 2 || reply.block_size !== 256 || reply.json_limit !== 640) {
            throw new Error('此底座不支持 OTA V2，请先更新配套 Base')
          }
        }
        return reply
      } catch (error) {
        if (!(error instanceof OtaTimeout) || attempt === 2) throw error
      }
    }
    throw new OtaTimeout('设备维护通道不可用')
  }

  async inspectDevice(): Promise<OtaDevice> {
    const info = await this.discovery('info')
    const status = await this.discovery('status')
    const identity = await this.discovery('info', 1)
    return { info, status, identity }
  }

  private async request(op: string, options: { data?: Uint8Array; offset?: number; timeoutMs?: number } = {}) {
    if (!this.sid || !this.seq || this.seq === 0xffffffff) throw new Error('OTA 会话未打开或序号已耗尽')
    const request: OtaReply = { op, sid: this.sid, seq: this.seq, offset: options.offset || 0, flags: 0 }
    if (options.data) {
      request.data = btoa(String.fromCharCode(...options.data))
      request.crc32 = otaCrc32(options.data)
    }
    // Exact replays are allowed for blocks. Activation is sent once, even when its ACK is lost.
    for (let attempt = 0; attempt < (op === 'activate' ? 1 : 3); attempt++) {
      let reply: OtaReply
      try {
        reply = await this.transport.exchange(request, options.timeoutMs || 5000)
      } catch (error) {
        if (error instanceof OtaTimeout && op !== 'activate' && attempt < 2) continue
        throw new OtaUncertain(`${op} 应答不明；请查询设备状态。${String(error)}`)
      }
      if (reply.op !== op || reply.sid !== this.sid || reply.seq !== this.seq) throw new OtaUncertain('OTA 回包会话不匹配')
      if (reply.code === 3) throw new OtaUncertain('OTA 会话已过期，请查询设备状态')
      validateReply(reply)
      if (reply.code === 2) {
        if (op === 'activate' || attempt === 2) throw new OtaUncertain('设备仍在忙；当前升级结果待查询')
        await this.sleep(50)
        continue
      }
      if (![0, 1].includes(Number(reply.code))) throw new Error(`设备拒绝 ${op}：code=${reply.code}, error=${reply.error}`)
      this.seq++
      return reply
    }
    throw new OtaUncertain('OTA 应答不明')
  }

  async upload(bytes: Uint8Array, pkg: Kz3OtaPackage): Promise<OtaDevice> {
    this.report('checking', 0, '正在核对目标设备与工程 BIN')
    const initial = await this.inspectDevice()
    const compatibility = otaCompatibilityError(initial.info, pkg)
    if (compatibility) throw new Error(compatibility)
    const blocked = otaStartError(initial.status)
    if (blocked) throw new Error(blocked)
    const session = await this.discovery('open')
    this.sid = Number(session.sid)
    this.seq = Number(session.next_seq)
    this.report('preparing', 2, '等待设备安全停机并准备接收')
    await this.request('begin', { data: bytes.slice(0, 256) })
    const readyDeadline = this.now() + 30000
    let ready = false
    while (this.now() < readyDeadline) {
      const status = await this.request('status')
      if (status.state === 2 && status.next_offset === 256) { ready = true; break }
      if (status.error && status.state !== 1) throw new Error(`设备准备失败：error=${status.error}`)
      await this.sleep(100)
    }
    if (!ready) throw new OtaUncertain('安全停机或擦除准备超时，设备可能保持维护停止，请查询状态')
    for (let offset = 256; offset < bytes.length; offset += 256) {
      const data = bytes.slice(offset, offset + 256)
      const reply = await this.request('data', { data, offset })
      if (reply.code !== 0 || reply.next_offset !== offset + data.length) throw new Error('设备未确认本块完整偏移，传输已停止')
      this.report('transferring', Math.min(88, 3 + Math.floor((offset + data.length) / bytes.length * 85)), `已传输 ${offset + data.length} / ${bytes.length} B`)
    }
    this.report('verifying', 90, '传输完成，等待设备验签')
    const verified = await this.request('finish', { timeoutMs: 30000 })
    if (verified.code !== 0 || verified.candidate !== pkg.packageId || verified.state !== 3) {
      throw new Error('设备未确认签名与候选包身份，未发送激活')
    }
    this.report('activating', 94, '正在激活安装；设备将重启，请保持供电')
    let committed = false
    try {
      const activated = await this.request('activate', { timeoutMs: 30000 })
      if (activated.code !== 0) throw new Error('设备未受理激活安装')
      committed = this.isCommitted(activated, pkg.packageId)
    } catch (error) {
      if (!(error instanceof OtaUncertain)) throw error
      // ACK loss is ambiguous: only read persisted installation and loaded identity below.
    } finally {
      // Matches flash_bin_uart.sh's UART transport: old Boot needs 8 seconds of complete TX silence.
      this.report('confirming', 95, '等待设备重启（串口静默 8 秒），随后回读安装与运行状态')
      await this.sleep(8000)
    }
    const deadline = this.now() + 60000
    let sequence: number | null = null
    while (this.now() < deadline) {
      try {
        const current = await this.inspectDevice()
        const status = current.status
        committed ||= this.isCommitted(status, pkg.packageId)
        if ([2, 3, 4, 5, 6, 7].includes(Number(status.phase)) && status.candidate !== pkg.packageId) {
          throw new Error('检测到其他工程安装事务，停止确认')
        }
        if (status.phase === 8) throw new Error('设备恢复失败，保持维护停止；请查询状态处理')
        const confirmed = status.phase === 1 && status.state === 0 && status.error === 0 &&
          (Number(status.flags) & (ACTIVE | CANDIDATE)) === ACTIVE && status.active === pkg.packageId &&
          current.identity.present === 1 && current.identity.package_id === pkg.packageId &&
          current.identity.project_id === pkg.projectId && current.identity.project_version === pkg.projectVersion &&
          current.identity.revision === pkg.revision
        if (confirmed && (committed || initial.status.active !== pkg.packageId)) {
          if (current.info.auto_run_after_ota !== 1) {
            this.report('complete', 100, '目标工程已安装；此 Base 未提供自动运行确认，请按维护状态复核')
            return current
          }
          if (RUNTIME.some((name) => status[name] === undefined)) throw new Error('缺少完整运行状态，不能确认升级成功')
          if ([3, 4].includes(Number(status.auto_run))) throw new OtaNotRunning(status, current)
          const running = !(Number(status.flags) & HOLD) && status.project_loaded === 1 &&
            status.project_state === 2 && status.active_fault_flags === 0 && status.run_error === 0
          const nextSequence = Number(status.scan_sequence)
          const delta = sequence === null ? 0 : (nextSequence - sequence) >>> 0
          if (running && sequence !== null && delta > 0 && delta < 0x80000000) {
            this.report('complete', 100, '升级成功，工程运行中（身份与扫描推进已确认）')
            return current
          }
          sequence = running ? nextSequence : null
        } else sequence = null
      } catch (error) {
        sequence = null
        if (!(error instanceof OtaTimeout)) throw error
      }
      await this.sleep(250)
    }
    throw new OtaUncertain('安装或运行确认超时，结果未知；请查询状态，不要直接重复烧录')
  }

  private isCommitted(status: OtaReply, packageId: string) {
    return [3, 4, 5].includes(Number(status.phase)) && (Number(status.flags) & (HOLD | CANDIDATE)) === (HOLD | CANDIDATE) && status.candidate === packageId
  }
}
