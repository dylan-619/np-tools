/** Signed project envelope from KZ3 tools/project_package.py; trust is checked by the device. */
export interface Kz3OtaPackage {
  projectId: string
  projectVersion: string
  revision: number
  size: number
  packageId: string
  contract: string
  layoutVersion: number
  baseApiVersion: number
  baseApiSize: number
  capabilities: number
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

/** Only validates structure and hashes locally. A matching hash does not verify the signature. */
export async function inspectKz3OtaPackage(bytes: Uint8Array): Promise<Kz3OtaPackage> {
  const reject = (message: string): never => { throw new Error(`OTA BIN 无效：${message}`) }
  if (bytes.length < 256 || hex(bytes.slice(0, 8)) !== '4b5a3350524a3100') {
    reject('请选择工程签名 BIN（KZ3PRJ1），Base / Bootloader 镜像不能用于程序 OTA')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (offset: number) => view.getUint32(offset, true)
  if (view.getUint16(8, true) !== 1 || view.getUint16(10, true) !== 256) reject('不支持的包头版本')
  if (u32(12) !== bytes.length || u32(16) !== bytes.length - 256 || !u32(16)) reject('文件长度与包头不一致')
  const rawId = bytes.slice(128, 176)
  const end = rawId.indexOf(0)
  const idLength = end < 0 ? rawId.length : end
  const projectId = new TextDecoder().decode(rawId.slice(0, idLength))
  if (!/^[A-Za-z0-9_.-]{1,48}$/.test(projectId) || rawId.slice(idLength).some((byte) => byte !== 0)) {
    reject('工程 ID 或填充无效')
  }
  const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')
  for (const offset of [192, 224]) {
    const scalar = BigInt(`0x${hex(bytes.slice(offset, offset + 32))}`)
    if (scalar < 1n || scalar >= order) reject('缺少有效格式的 P-256 签名')
  }
  if (await sha256(bytes.slice(256)) !== hex(bytes.slice(96, 128))) reject('负载 SHA-256 不匹配')

  // Descriptor pointers are relative to execution_base, confined to signed readonly payload.
  const readonlyEnd = u32(28)
  const read = (address: number, length: number, alignment = 1): Uint8Array => {
    const offset = address - u32(20)
    if (offset < 0 || length <= 0 || address % alignment || offset + length > readonlyEnd ||
      256 + offset + length > bytes.length) reject('描述符指针超出签名只读区')
    return bytes.slice(256 + offset, 256 + offset + length)
  }
  const descriptor = read(u32(20) + u32(44), 180, 4)
  const desc = new DataView(descriptor.buffer)
  const d32 = (offset: number) => desc.getUint32(offset, true)
  if (d32(0) !== 0x3144504b || desc.getUint16(4, true) !== 2 || desc.getUint16(6, true) !== 180 || d32(12) !== 32) {
    reject('工程描述符或 ProjectLogicApi 版本无效')
  }
  const readString = (address: number, length: number, limit: number) => {
    if (length < 1 || length > limit) reject('描述符字符串长度无效')
    const raw = read(address, length + 1)
    if (raw[length] !== 0 || raw.slice(0, length).some((byte) => byte < 0x21 || byte > 0x7e)) {
      reject('描述符字符串无效')
    }
    return new TextDecoder().decode(raw.slice(0, length))
  }
  if (readString(d32(16), d32(20), 48) !== projectId) reject('描述符与包头工程 ID 不一致')
  const projectVersion = readString(d32(24), d32(28), 32)
  if (!/^[0-9a-f]{64}$/.test(readString(d32(32), d32(36), 64))) reject('点表 manifest 摘要无效')
  read(d32(8), 32, 4)
  read(d32(40), d32(44), 4)
  if (d32(92) !== u32(52)) reject('描述符与包头能力要求不一致')
  return {
    projectId, projectVersion, revision: u32(176), size: bytes.length,
    packageId: await sha256(bytes), contract: hex(bytes.slice(64, 96)),
    layoutVersion: u32(184), baseApiVersion: u32(56), baseApiSize: u32(60), capabilities: u32(52),
  }
}
