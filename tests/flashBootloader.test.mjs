import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { webcrypto } from 'node:crypto'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { createServer } from 'vite'

const server = await createServer({
  root: process.env.NP_TOOLS_TEST_ROOT || process.cwd(), configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
})
after(() => server.close())
const { useFlashStore } = await server.ssrLoadModule('/src/stores/flashStore.ts')
const BASE = 'kz3_f427_app'
const BOOT = 'kz3_f427_bootloader'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setup(t, overrides = {}) {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: webcrypto }
  const pinia = createPinia()
  setActivePinia(pinia)
  const calls = []
  mockIPC(async (command, args) => {
    calls.push({ command, args })
    if (overrides[command]) return overrides[command](args)
    if (command === 'flash_inspect_image') return inspection(args.profileId, args.hexPath)
    if (command === 'flash_probe_target') return {
      profileId: args.profileId, deviceId: 0x419, isCompatible: true, message: 'MCU 已匹配',
    }
    if (command === 'flash_start') {
      window.__TAURI_INTERNALS__.runCallback(args.onProgress.id, {
        index: 0, message: { state: 'success', percent: 100, message: '已写入并校验', isTerminal: true },
      })
      return
    }
    if (command === 'flash_cancel') return
    throw new Error(`禁止未声明调用：${command}`)
  })
  t.after(() => {
    clearMocks()
    disposePinia(pinia)
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })
  const store = useFlashStore()
  store.productProfiles = [
    { id: 'sjzdv3_f411', label: 'SJZDV3', supportsSjzdSnPipeline: true },
    { id: BASE, label: 'KZ3 控制器', imageKind: 'Base 固件 HEX', supportsSjzdSnPipeline: false },
    { id: BOOT, label: 'KZ3 Bootloader', imageKind: 'Bootloader HEX', supportsSjzdSnPipeline: false },
  ]
  store.toolInfo = { isAvailable: true, cliPath: '/test/STM32_Programmer_CLI', probes: [] }
  store.selectedProductId = BASE
  store.selectedProbeSn = 'TESTPROBE123'
  store.selectedHexPath = '/test/base.hex'
  return { store, calls }
}

function inspection(profileId, filePath) {
  return { profileId, filePath, validated: true, fileSha256: 'test-sha256', message: '镜像已通过' }
}

test('选择控制器默认 Base，切换 Bootloader 后产品仍为 KZ3，并清除旧路径及校验', async t => {
  const { store } = setup(t)
  await store.inspectSelectedImage()
  await store.probeSelectedTarget()
  assert.equal(store.isBootloader, false)
  assert.equal(store.canStartFlashing, true)
  store.selectedProfileId = BOOT
  assert.equal(store.selectedProductId, BASE)
  assert.equal(store.isControllerProfile, true)
  assert.equal(store.isBootloader, true)
  assert.equal(store.selectedHexPath, '')
  assert.equal(store.imageInspection, null)
  assert.equal(store.targetInfo, null)
  assert.equal(store.canStartFlashing, false)
  store.selectedProductId = 'sjzdv3_f411'
  assert.equal(store.isControllerProfile, false)
  assert.equal(store.isBootloader, false)
})

test('改变路径立即失效，异步旧镜像结果不能恢复烧录许可', async t => {
  const pending = deferred()
  const { store } = setup(t, { flash_inspect_image: () => pending.promise })
  const task = store.inspectSelectedImage()
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  pending.resolve(inspection(BASE, '/test/base.hex'))
  assert.equal(await task, null)
  assert.equal(store.imageInspection, null)
  assert.equal(store.isImageValidated, false)
  store.imageInspection = inspection(BOOT, '/test/another.hex')
  assert.equal(store.isImageValidated, false)
})

test('探针或任务变化后，不显示旧 MCU 的匹配状态', async t => {
  const pending = deferred()
  const { store } = setup(t, { flash_probe_target: () => pending.promise })
  const task = store.probeSelectedTarget()
  store.selectedProbeSn = 'OTHERPROBE456'
  pending.resolve({ profileId: BASE, isCompatible: true, message: '旧探针 MCU' })
  assert.equal(await task, null)
  assert.equal(store.targetInfo, null)
})

test('未确认的 Bootloader 不进入预检或写入', async t => {
  const { store, calls } = setup(t)
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  await store.startFlashing()
  assert.match(store.errorMsg, /请先确认/)
  assert.equal(calls.length, 0)
  assert.equal(store.isFlashing, false)
})

test('Bootloader 未选择探针时禁止写入，不使用默认设备', async t => {
  const { store, calls } = setup(t)
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  await store.inspectSelectedImage()
  store.selectedProbeSn = ''
  assert.equal(store.canStartFlashing, false)
  await store.startFlashing(true)
  assert.match(store.errorMsg, /必须选择具体的 ST-Link/)
  assert.equal(calls.some(c => c.command === 'flash_start'), false)
})

test('确认后按 Bootloader 档案和探针调用后端，收到完成事件才显示成功', async t => {
  const { store, calls } = setup(t)
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  await store.startFlashing(true)
  assert.deepEqual(calls.map(c => c.command), ['flash_inspect_image', 'flash_probe_target', 'flash_start'])
  const args = calls.at(-1).args
  assert.equal(args.profileId, BOOT)
  assert.equal(args.hexPath, '/test/boot.hex')
  assert.equal(args.probeSn, 'TESTPROBE123')
  assert.equal(args.bootloaderConfirmed, true)
  assert.equal(store.progress.state, 'success')
  assert.equal(store.isFlashing, false)
  store.selectedProfileId = BASE
  assert.equal(store.progress.state, 'idle')
  assert.equal(store.selectedHexPath, '')
})

test('Base 仍可直接烧录，不要求 Bootloader 确认', async t => {
  const { store, calls } = setup(t)
  await store.startFlashing()
  assert.equal(calls.at(-1).args.profileId, BASE)
  assert.equal(calls.at(-1).args.bootloaderConfirmed, false)
  assert.equal(store.progress.state, 'success')
})

test('MCU 不匹配或预检抛错时，不调用写入且清除忙状态', async t => {
  for (const overrides of [
    { flash_probe_target: () => ({ profileId: BOOT, isCompatible: false, message: 'MCU 不匹配' }) },
    { flash_inspect_image: () => { throw new Error('镜像越界') } },
    { flash_start: () => { throw new Error('校验失败') } },
  ]) {
    await t.test('错误传播到任务结果', async t => {
      const { store, calls } = setup(t, overrides)
      store.selectedProfileId = BOOT
      store.selectedHexPath = '/test/boot.hex'
      await store.startFlashing(true)
      if (!overrides.flash_start) assert.equal(calls.some(c => c.command === 'flash_start'), false)
      assert.equal(store.progress.state, 'error')
      assert.equal(store.isFlashing, false)
      assert.notEqual(store.errorMsg, '')
    })
  }
})

test('预检期间锁定任务，重复点击和取消均不能造成后续写入', async t => {
  const pending = deferred()
  const { store, calls } = setup(t, { flash_inspect_image: () => pending.promise })
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  const task = store.startFlashing(true)
  assert.equal(store.isFlashing, true)
  await store.startFlashing(true)
  await store.cancelFlashing()
  assert.equal(store.isFlashing, true, '必须等待正在进行的预检退出')
  pending.resolve(inspection(BOOT, '/test/boot.hex'))
  await task
  assert.equal(calls.filter(c => c.command === 'flash_inspect_image').length, 1)
  assert.equal(calls.some(c => c.command === 'flash_start'), false)
  assert.match(store.progress.message, /取消/)
  assert.equal(store.isFlashing, false)
})

test('预检过程中参数变化，必须重新确认而不能沿用先前任务', { timeout: 2000 }, async t => {
  const pending = deferred()
  const { store, calls } = setup(t, { flash_probe_target: () => pending.promise })
  const task = store.startFlashing()
  while (!store.isProbingTarget) await new Promise(resolve => setImmediate(resolve))
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  pending.resolve({ profileId: BASE, isCompatible: true, message: '旧 MCU' })
  await task
  assert.equal(calls.some(c => c.command === 'flash_start'), false)
  assert.match(store.errorMsg, /参数已变化/)
  assert.equal(store.isFlashing, false)
})


test('写入阶段取消后等待后端退出，再解除参数锁定', { timeout: 2000 }, async t => {
  const pending = deferred()
  const { store, calls } = setup(t, { flash_start: () => pending.promise })
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  const task = store.startFlashing(true)
  while (!calls.some(c => c.command === 'flash_start')) await new Promise(resolve => setImmediate(resolve))
  await store.cancelFlashing()
  assert.equal(calls.filter(c => c.command === 'flash_cancel').length, 1)
  assert.equal(store.isFlashing, true)
  pending.reject(new Error('用户已取消烧录任务'))
  await task
  assert.equal(store.isFlashing, false)
  assert.equal(store.progress.state, 'error')
  assert.match(store.progress.message, /取消/)
})


test('镜像和 MCU 已通过但探针为空时说明原因，枚举到唯一探针后可烧录', async t => {
  const { store } = setup(t, {
    flash_probe_tool: () => ({ isAvailable: true, cliPath: '/test/STM32_Programmer_CLI',
      probes: [{ index: 0, serialNumber: 'DETECTED123', description: '实测格式探针' }] }),
  })
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  store.selectedProbeSn = ''
  await store.inspectSelectedImage()
  await store.probeSelectedTarget()
  assert.equal(store.targetInfo.isCompatible, true)
  assert.equal(store.canStartFlashing, false)
  assert.match(store.startDisabledReason, /尚未识别到 ST-Link/)
  await store.probeTool()
  assert.equal(store.selectedProbeSn, 'DETECTED123')
  assert.equal(store.canStartFlashing, true)
  assert.equal(store.startDisabledReason, '')
})

test('探针拔出后清除旧选择和 MCU 结果，Bootloader 不能沿用旧许可', async t => {
  const { store } = setup(t, {
    flash_probe_tool: () => ({ isAvailable: true, cliPath: '/test/STM32_Programmer_CLI', probes: [] }),
  })
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  await store.inspectSelectedImage()
  await store.probeSelectedTarget()
  assert.equal(store.canStartFlashing, true)
  await store.probeTool()
  assert.equal(store.selectedProbeSn, '')
  assert.equal(store.targetInfo, null)
  assert.equal(store.canStartFlashing, false)
  assert.match(store.startDisabledReason, /重新检测/)
})

test('多探针保留有效选择；没有有效选择时由用户选择，不默认换到其他设备', async t => {
  const probes = [
    { index: 0, serialNumber: 'FIRST123', description: '探针一' },
    { index: 1, serialNumber: 'SECOND456', description: '探针二' },
  ]
  const { store } = setup(t, {
    flash_probe_tool: () => ({ isAvailable: true, cliPath: '/test/STM32_Programmer_CLI', probes }),
  })
  store.selectedProfileId = BOOT
  store.selectedHexPath = '/test/boot.hex'
  store.selectedProbeSn = ''
  await store.inspectSelectedImage()
  await store.probeTool()
  assert.equal(store.selectedProbeSn, '')
  assert.equal(store.canStartFlashing, false)
  assert.match(store.startDisabledReason, /请选择本次烧录/)
  store.selectedProbeSn = 'SECOND456'
  await store.probeTool()
  assert.equal(store.selectedProbeSn, 'SECOND456')
  assert.equal(store.canStartFlashing, true)
})
