import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'
import { createPinia, disposePinia, setActivePinia } from 'pinia'

const server = await createServer({ configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' })
after(() => server.close())
const { inspectKz3OtaPackage } = await server.ssrLoadModule('/src/utils/kz3OtaPackage.ts')
const { Kz3OtaClient, OtaTimeout, OtaUncertain, OtaNotRunning, createOtaUartTransport,
  otaCrc32, otaCompatibilityError } = await server.ssrLoadModule('/src/utils/kz3OtaProtocol.ts')
const { useSerialStore } = await server.ssrLoadModule('/src/stores/serialStore.ts')
const { useKz3MaintenanceStore } = await server.ssrLoadModule('/src/stores/kz3MaintenanceStore.ts')
const { useKz3OtaStore } = await server.ssrLoadModule('/src/stores/kz3OtaStore.ts')
const ZERO = '0'.repeat(64)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Deliberately structural-only signature scalars; the mock never claims device signature trust.
function fixture() {
  const bytes = new Uint8Array(1027)
  const view = new DataView(bytes.buffer)
  const u32 = (offset, value) => view.setUint32(offset, value, true)
  const text = (offset, value) => bytes.set(new TextEncoder().encode(value), offset)
  text(0, 'KZ3PRJ1\0')
  view.setUint16(8, 1, true)
  view.setUint16(10, 256, true)
  u32(12, bytes.length); u32(16, bytes.length - 256)
  u32(20, 0x08080000); u32(28, bytes.length - 256)
  u32(44, 0); u32(56, 0x20001); u32(60, 104); u32(176, 7); u32(184, 2)
  text(128, 'test-project')
  bytes[223] = bytes[255] = 1
  u32(256, 0x3144504b)
  view.setUint16(260, 2, true); view.setUint16(262, 180, true)
  for (const [offset, value] of [[8, 0x08080100], [12, 32], [16, 0x08080140], [20, 12],
    [24, 0x08080160], [28, 5], [32, 0x08080180], [36, 64], [40, 0x08080200], [44, 32]]) u32(256 + offset, value)
  text(256 + 0x140, 'test-project\0'); text(256 + 0x160, '1.0.0\0'); text(256 + 0x180, `${'a'.repeat(64)}\0`)
  bytes.set(Buffer.from(hash(bytes.slice(256)), 'hex'), 96)
  return bytes
}

const bytes = fixture()
const pkg = await inspectKz3OtaPackage(bytes)
function simulator(options = {}) {
  let time = 0, active = false, finished = false, scan = options.scanStart ?? 100
  const calls = [], sleeps = [], events = []
  const info = { op: 'info', code: 0, query: 0, sn: '020300000002', channel: 1, peer: 0,
    base_api_version: 0x20001, base_api_size: 104, layout_version: 2, capabilities: 0,
    slot_size: 20000, block_size: 256, json_limit: 640, phase: 1, flags: 128, revision: 6,
    ota_protocol: 2, update_enabled: 1, auto_run_after_ota: options.autoRun ?? 1,
    contract: ZERO, base_version: '2.0.0', board_type: 'KZ3', ...options.info }
  const oldId = options.samePackage ? pkg.packageId : 'b'.repeat(64)
  const status = (request, extra = {}) => ({ op: request.op, code: 0, state: 0,
    flags: 128, next_offset: 0, progress: 0, error: 0, active: active ? pkg.packageId : oldId,
    candidate: ZERO, backup: ZERO, project_loaded: 1, project_state: 2, scan_sequence: (scan++ >>> 0),
    active_fault_flags: 0, auto_run: 2, run_error: 0, phase: active ? 1 : options.initialStatus?.phase ?? 1,
    ...(request.sid === undefined ? {} : { sid: request.sid, seq: request.seq }), ...extra })
  const transport = { async exchange(request, timeoutMs) {
    calls.push(structuredClone(request))
    if (options.intercept) {
      const intercepted = await options.intercept(request, calls, status)
      if (intercepted !== undefined) return intercepted
    }
    if (request.op === 'info') return request.flags === 1
      ? { op: 'info', code: 0, query: 1, present: 1, revision: active ? pkg.revision : 6,
        project_id: active ? pkg.projectId : 'old-project', project_version: active ? pkg.projectVersion : '0.9.0',
        package_id: active ? pkg.packageId : oldId, ...(active ? options.identity : options.initialIdentity) }
      : { ...info }
    if (request.op === 'open') return { op: 'open', code: 0, sid: 11, next_seq: 1, ttl_ms: 120000 }
    if (request.op === 'begin') return status(request, { state: 1, phase: 1, flags: 129 })
    if (request.op === 'data') return status(request, { state: 2, next_offset: request.offset + Buffer.from(request.data, 'base64').length })
    if (request.op === 'finish') { finished = true; return status(request, { state: 3, flags: 193, candidate: options.badCandidate ? oldId : pkg.packageId }) }
    if (request.op === 'activate') {
      active = true
      if (options.lostActivate) throw new OtaTimeout('lost ACK')
      return status(request, { phase: 3, state: 3, flags: 193, candidate: pkg.packageId })
    }
    if (request.op === 'status') {
      if (active) return status(request, options.stopped ? { auto_run: 3, project_state: 1, run_error: 2, flags: 129 } : options.finalStatus)
      if (request.sid) return status(request, { state: finished ? 3 : 2, flags: 129, next_offset: 256 })
      return status(request, options.initialStatus)
    }
    throw new Error(`Unexpected operation ${request.op}, ${timeoutMs}`)
  } }
  const client = new Kz3OtaClient(transport, {
    now: () => time, sleep: async (ms) => { sleeps.push(ms); time += ms },
    progress: (event) => events.push(event), expectedSn: options.expectedSn,
  })
  return { client, calls, sleeps, events, info }
}

test('识别工程 ID、版本、修订、长度和完整包 SHA-256', () => {
  assert.equal(pkg.projectId, 'test-project'); assert.equal(pkg.projectVersion, '1.0.0')
  assert.equal(pkg.revision, 7); assert.equal(pkg.packageId, hash(bytes))
})
test('拒绝 Base/Boot 镜像、截断、损坏负载和未签名包', async () => {
  for (const mutate of [b => b.fill(0, 0, 8), b => b.fill(0, 192, 256), b => b[900] ^= 1]) {
    const bad = bytes.slice(); mutate(bad); await assert.rejects(inspectKz3OtaPackage(bad))
  }
  await assert.rejects(inspectKz3OtaPackage(bytes.slice(0, -1)))
})
test('拒绝描述符地址越界和工程身份不一致', async () => {
  for (const [offset, value] of [[272, 0xffffffff], [272, 0x08080160]]) {
    const bad = bytes.slice(); new DataView(bad.buffer).setUint32(offset, value, true)
    bad.set(Buffer.from(hash(bad.slice(256)), 'hex'), 96)
    await assert.rejects(inspectKz3OtaPackage(bad))
  }
})
test('CRC32 符合标准向量', () => assert.equal(otaCrc32(new TextEncoder().encode('123456789')), 'cbf43926'))
test('只读查询不打开会话、不写入、不激活', async () => {
  const mock = simulator(); const result = await mock.client.inspectDevice()
  assert.equal(result.info.sn, '020300000002')
  assert.deepEqual(mock.calls.map(x => x.op), ['info', 'status', 'info'])
})
test('完整升级：精确传包、设备验签、单次激活、静默八秒和运行推进', async () => {
  const mock = simulator(); const result = await mock.client.upload(bytes, pkg)
  const blocks = mock.calls.filter(x => ['begin', 'data'].includes(x.op))
  assert.deepEqual(Buffer.concat(blocks.map(x => Buffer.from(x.data, 'base64'))), Buffer.from(bytes))
  assert.deepEqual(blocks.map(x => x.offset), [0, 256, 512, 768, 1024])
  for (const block of blocks) assert.equal(block.crc32, otaCrc32(Buffer.from(block.data, 'base64')))
  assert.equal(mock.calls.filter(x => x.op === 'activate').length, 1)
  assert.ok(mock.sleeps.includes(8000)); assert.ok(mock.sleeps.includes(250))
  assert.equal(result.status.active, pkg.packageId); assert.equal(mock.events.at(-1).percent, 100)
  assert.ok(!mock.calls.some(x => ['abort', 'exit', 'accept_data', 'reboot', 'rollback'].includes(x.op)))
})
test('已核对 SN 变化时禁止打开升级会话', async () => {
  const mock = simulator({ expectedSn: 'different' })
  await assert.rejects(mock.client.upload(bytes, pkg), /SN/)
  assert.ok(!mock.calls.some(x => x.op === 'open'))
})
test('契约、容量、能力或版本不匹配时禁止发送 begin', async () => {
  for (const info of [{ contract: 'a'.repeat(64) }, { slot_size: 1 }, { base_api_version: 1 }, { update_enabled: 0 }]) {
    const mock = simulator({ info }); await assert.rejects(mock.client.upload(bytes, pkg))
    assert.ok(!mock.calls.some(x => x.op === 'begin'))
  }
  assert.match(otaCompatibilityError({ ...simulator().info, capabilities: 0 }, { ...pkg, capabilities: 1 }), /不匹配/)
})
test('不覆盖接收中、已验签、已提交或恢复中的既存事务', async () => {
  for (const initialStatus of [{ state: 1 }, { state: 2 }, { state: 3 }, { state: 4 },
    ...[2, 3, 4, 5, 6, 7].map(phase => ({ phase })),
    ...[1, 2, 3].map(state => ({ phase: 8, state }))]) {
    const mock = simulator({ initialStatus }); await assert.rejects(mock.client.upload(bytes, pkg), /事务/)
    assert.ok(!mock.calls.some(x => ['begin', 'abort'].includes(x.op)))
  }
})
const firstInstallCases = [
  { label: '已初始化但尚无工程', status: { phase: 0, state: 0, flags: 1, active: ZERO } },
  { label: '全新设备的空白升级记录', status: { phase: 8, state: 4, flags: 1, error: 3, active: ZERO } },
  { label: '无已装载工程的恢复失败', status: { phase: 8, state: 0, flags: 131 } },
]
const absentIdentity = { present: 0, revision: 0, project_id: '', project_version: '', package_id: ZERO }
for (const scenario of firstInstallCases) {
  test(`首次安装入口允许${scenario.label}并完成安装运行确认`, async () => {
    const mock = simulator({ initialStatus: { ...scenario.status, project_loaded: 0, project_state: 0, scan_sequence: 0 }, initialIdentity: absentIdentity })
    await mock.client.upload(bytes, pkg)
    assert.equal(mock.calls.filter(request => request.op === 'begin').length, 1)
    assert.equal(mock.calls.filter(request => request.op === 'activate').length, 1)
    assert.equal(mock.events.at(-1).stage, 'complete')
    assert.ok(!mock.calls.some(request => ['abort', 'accept_data', 'exit', 'rollback'].includes(request.op)))
  })
  test(`首次安装界面允许${scenario.label}`, async t => {
    const { ota } = stores(t)
    await ota.selectFile(new File([bytes], 'project.bin'))
    ota.device = { info: simulator().info, status: scenario.status, identity: absentIdentity }
    ota.devicePort = 'mock-uart'
    assert.equal(ota.disabledReason, '')
  })
}
test('传输超时仅原样重试同一个块和 seq', async () => {
  let missed = false
  const mock = simulator({ intercept(request) { if (request.op === 'data' && !missed) { missed = true; throw new OtaTimeout('lost') } } })
  await mock.client.upload(bytes, pkg)
  const data = mock.calls.filter(x => x.op === 'data')
  assert.deepEqual(data[0], data[1])
})
test('应答不明最多三次，停止后不补发 activate', async () => {
  const mock = simulator({ intercept(request) { if (request.op === 'data') throw new OtaTimeout('lost') } })
  await assert.rejects(mock.client.upload(bytes, pkg), OtaUncertain)
  assert.equal(mock.calls.filter(x => x.op === 'data').length, 3)
  assert.ok(!mock.calls.some(x => x.op === 'activate'))
})
test('错误块偏移或候选包身份不会进入激活', async () => {
  for (const options of [{ badCandidate: true }, { intercept(request, _calls, status) {
    if (request.op === 'data') return status(request, { next_offset: 123 })
  } }]) {
    const mock = simulator(options); await assert.rejects(mock.client.upload(bytes, pkg))
    assert.ok(!mock.calls.some(x => x.op === 'activate'))
  }
})
test('激活 ACK 丢失只读消歧，绝不重发 activate', async () => {
  const mock = simulator({ lostActivate: true }); await mock.client.upload(bytes, pkg)
  assert.equal(mock.calls.filter(x => x.op === 'activate').length, 1)
  const index = mock.calls.findIndex(x => x.op === 'activate')
  assert.ok(mock.calls.slice(index + 1).every(x => ['info', 'status'].includes(x.op) && x.sid === undefined))
})
test('同包重装 ACK 丢失，旧活动身份不能证明本次安装完成', async () => {
  const mock = simulator({ samePackage: true, lostActivate: true })
  await assert.rejects(mock.client.upload(bytes, pkg), OtaUncertain)
  assert.ok(!mock.events.some(x => x.stage === 'complete'))
})
test('已安装但自动运行被阻止时单独报告，不清零数据或退出维护', async () => {
  const mock = simulator({ stopped: true })
  await assert.rejects(mock.client.upload(bytes, pkg), OtaNotRunning)
  assert.ok(!mock.calls.some(x => ['accept_data', 'exit'].includes(x.op)))
})
test('扫描停滞或未清故障时不显示运行成功，支持 uint32 扫描回绕', async () => {
  for (const finalStatus of [{ scan_sequence: 12 }, { active_fault_flags: 1 }, { run_error: 1 }]) {
    const mock = simulator({ finalStatus }); await assert.rejects(mock.client.upload(bytes, pkg), OtaUncertain)
    assert.ok(!mock.events.some(x => x.stage === 'complete'))
  }
  const wrapping = simulator({ scanStart: 0xfffffffc }); await wrapping.client.upload(bytes, pkg)
  assert.equal(wrapping.events.at(-1).stage, 'complete')
})
test('加载工程身份必须同时匹配 ID、版本和修订', async () => {
  for (const identity of [{ project_id: 'other' }, { project_version: 'wrong' }, { revision: 6 }]) {
    const mock = simulator({ identity }); await assert.rejects(mock.client.upload(bytes, pkg), OtaUncertain)
  }
})
test('不支持自动运行的 Base 仅报告安装完成', async () => {
  const mock = simulator({ autoRun: 0 }); await mock.client.upload(bytes, pkg)
  assert.match(mock.events.at(-1).message, /未提供自动运行确认/)
})
test('UART 解析跨块 JSON、忽略日志/重复字段/过长行/异会话应答', async () => {
  const wires = [], uart = createOtaUartTransport(async wire => { wires.push(wire) })
  const promise = uart.transport.exchange({ op: 'status', sid: 1, seq: 2 }, 200)
  const feed = text => uart.feed(new TextEncoder().encode(text))
  feed(`noise\n${'x'.repeat(700)}\nOTA,{"op":"status","sid":9,"seq":2}\n`)
  feed('OTA,{"op":"status","sid":1,"sid":1,"seq":2,"poison":true}\n')
  feed('OTA,{"op":"status","sid":1,')
  await new Promise(resolve => setTimeout(resolve, 90))
  feed('"seq":2,"code":0}\r\n')
  assert.deepEqual(await promise, { op: 'status', sid: 1, seq: 2, code: 0 })
  assert.ok(wires[0].startsWith('@OTA,')); assert.ok(wires[0].endsWith('\r\n')); uart.dispose()
})
test('UART 超时及清理会终止挂起请求', async () => {
  const uart = createOtaUartTransport(async () => {})
  await assert.rejects(uart.transport.exchange({ op: 'info' }, 5), OtaTimeout)
  const pending = uart.transport.exchange({ op: 'info' }, 200)
  uart.dispose(); await assert.rejects(pending, OtaUncertain)
})

function stores(t) {
  const previous = globalThis.window
  const writes = []
  globalThis.window = { setTimeout, clearTimeout, __TAURI_INTERNALS__: {
    invoke: async (command, args) => {
      if (command === 'plugin:event|listen') return 1
      if (command === 'serial_write') { writes.push(args); return }
      throw new Error(`未声明的 IPC：${command}`)
    }, transformCallback: () => 1,
  } }
  const pinia = createPinia(); setActivePinia(pinia)
  const serial = useSerialStore(); serial.connectedPort = 'mock-uart'
  t.after(() => { disposePinia(pinia); globalThis.window = previous })
  return { serial, maintenance: useKz3MaintenanceStore(), ota: useKz3OtaStore(), writes }
}
test('OTA 串口租约阻止普通发送、配置查询、断开和引脚切换，释放后恢复', async t => {
  const { serial, maintenance, writes } = stores(t)
  const lease = serial.acquireExclusive('程序 OTA')
  assert.equal(maintenance.isBusy, true)
  await assert.rejects(serial.sendRaw('@RST'), /独占/)
  await assert.rejects(maintenance.runQuery('system'), /独占/)
  await assert.rejects(maintenance.runWrite('@RST'), /独占/)
  await assert.rejects(serial.disconnect(), /独占/)
  await serial.toggleDtr(); await serial.toggleRts()
  assert.throws(() => serial.acquireExclusive('other'))
  await lease.send('@OTA,{}\r\n'); assert.equal(writes.length, 1)
  lease.release(); assert.equal(serial.exclusiveOwner, ''); assert.equal(maintenance.isBusy, false)
  await assert.rejects(lease.send('@OTA,{}\r\n'), /失效/)
  await serial.sendRaw('@CFG,SYS,SHOW'); assert.equal(writes.length, 2)
})
test('OTA 文件选择与设备查询不会继承失效文件或旧串口快照', async t => {
  const { serial, ota } = stores(t)
  await ota.selectFile(new File([bytes], 'project.bin')); assert.equal(ota.pkg.projectId, pkg.projectId)
  await ota.selectFile(new File([bytes.slice(0, 10)], 'broken.bin')); assert.equal(ota.pkg, null)
  ota.device = { info: { sn: 'old' } }; ota.devicePort = 'mock-uart'
  serial.connectedPort = null; assert.equal(ota.device, null)
})
test('设备查询失败后释放串口租约并要求重新核对目标', async t => {
  const { serial, ota } = stores(t)
  let receive
  t.mock.method(serial, 'registerChunkListener', (_id, listener) => { receive = listener })
  window.__TAURI_INTERNALS__.invoke = async (command) => {
    if (command !== 'serial_write') throw new Error(command)
    receive(new TextEncoder().encode('OTA,{"op":"info","query":0,"code":0,"ota_protocol":1}\n'))
  }
  await ota.queryDevice()
  assert.match(ota.error, /不支持 OTA V2/)
  assert.equal(ota.busy, false); assert.equal(ota.activity, '')
  assert.equal(serial.exclusiveOwner, ''); assert.equal(ota.device, null)
})
