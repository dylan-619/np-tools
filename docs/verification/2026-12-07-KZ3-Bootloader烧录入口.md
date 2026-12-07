# KZ3 Bootloader 烧录入口验证记录

- 当前任务：软件实现及隔离验证完成；通过新入口的实板烧录、原生系统对话框及启动验收待实板。
- 日期：2026-12-07。
- 仓库：`np-iot-products/np-tools`，分支 `main`。
- 源码基线：`c5bd521249cb15c241f205ceeb828034ff37d6cc`；首轮验证覆盖其上的功能变更，已提交为 `f19b5ba`；下述探针识别修复以该提交为基线。
- 环境：macOS；Node `v24.0.0`、pnpm `10.33.0`、Rust/Cargo `1.96.0`。

## 实现范围与约束

交付与设置 → ST-Link 固件烧录 → KZ3 控制器，新增“控制器烧录内容”，可选 Base 和 Bootloader。默认仍选择 Base；Bootloader 完成后可点击“继续烧录 Base 固件”，重新选文件并审查。

Bootloader 固定档案 `kz3_f427_bootloader`：地址 `0x08000000..0x0801FFFF`，目标 Device ID `0x419`，每次覆盖确认并指定 ST-Link 探针。后端在执行 CLI 前重新检查 HEX、向量表、地址和 MCU 系列，使用 `-d <HEX> -v -rst`；不传入 Mass Erase 或 Option Bytes 命令。Base 固定范围保持 `0x08020000..0x0807FFFF`，工程区不在两种档案的写入范围内。

参数切换立即清空旧审查和目标结果；预检及写入期间锁定参数。过期异步响应不恢复许可；取消预检或 MCU 核验后不得继续写入，写入阶段取消后等待后端任务退出再解锁。

地址和芯片系列校验不能证明 Bootloader/Base 启动协议或所有板型兼容性，仍须选择目标 STM32F427VGT6 与 Base 配套的镜像。Bootloader 成功提示不代表应用已启动。

## 自动化验证

| 命令 | 结果 |
| --- | --- |
| `pnpm test:flash` | 14/14 通过 |
| `pnpm test:protocol` | 167/167 通过 |
| `cargo test -p flash-service --offline` | 16 通过，2 个依赖外部 HEX 的测试默认忽略 |
| `cargo check -p desktop --offline` | 通过 |
| `pnpm build` | 类型检查及生产构建通过；有 Dashboard 大于 500 kB 的分包提示 |
| `pnpm exec eslint src/api/flashApi.ts src/stores/flashStore.ts src/views/FlashView.vue tests/flashBootloader.test.mjs` | 通过，无错误或警告 |
| `git diff --check` | 通过 |

回归覆盖 Bootloader/Base 分区互拒、边界最后一个字节及越界、错误 MSP/Reset_Handler、未确认或缺少探针时禁止启动 CLI、F407 ID 拒绝、F427 ID 放行、SJZD F411/F412 原行为、预检及写入阶段取消、重复启动、过期镜像/MCU 响应和错误传播。模拟 CLI 记录确认先核验 MCU 再写入，写入命令含 `-v -rst`，不含 `-e`。

新增分区测试在实现前确实失败（列表缺少 `kz3_f427_bootloader`），实现后通过。新增前端和 Rust 烧录回归已接入现有 CI；本次仅本地运行，未推送或触发远端 CI。

## 真实 HEX 离线检查

命令：设置 `KZ3_BOOT_HEX` 和 `KZ3_BASE_HEX` 后运行：

```sh
cargo test -p flash-service --offline validates_real_kz3_bootloader_base_hex_from_environment -- --ignored --nocapture
```

文件来自配套固件仓库 `KZ3_F427_SLE_V1`，只读取，不重建、不执行设备操作。

| 文件 | 数据字节数 | 实际范围 | SHA-256 |
| --- | ---: | --- | --- |
| `build/.internal/bootloader-release/KZ3_F427_BOOTLOADER_CANDIDATE.hex` | 772 | `0x08000000..0x08000303` | `a4a3f7b255efe1597b4609a20f49761eab488d6824e203d7f5b2fbd94cfe67a9` |
| 首轮 `build/KZ3_BASE_V4_0_0.hex` | 302588 | `0x08020000..0x08069DFF` | `ac07d78863d8f74c07f279b18288902bb18f2a0264f6c1e30df6dcaef2990736` |
| 补充 `works/recovery/2026-12-07-004B0030-34325115-33343539/internal-clock-before-compat.hex` | 301956 | `0x08020000..0x08069B87` | `864e10fee60bae4f9ec7df6809d7625f3c1ade80aa17fa1ae44fc07f2a5a88b5` |

首轮 Bootloader 与构建 Base 的档案检查及交叉拒绝均通过。最终复跑时，构建 Base 的原路径已不存在，测试明确返回“固件文件不存在”，不是解析失败；未重新生成或修改配套固件仓库。随后使用现存实板 Base 备份补充同一测试，Bootloader/Base 两种档案及交叉拒绝均通过。备份检查不能代替当前最新 Base 的再次验证，也不证明启动兼容性。

## 界面验证

浏览器加载真实 Vue 页面，模拟 Tauri/ST-Link IPC，不连接硬件；按桌面窗口配置 `1100 × 760` 验证：

1. 选择 KZ3 后显示烧录内容，默认 Base，可切换 Bootloader。
2. 未审查文件时烧录按钮禁用；通过模拟审查后可进入确认。
3. 确认消息包含文件、探针及覆盖影响；取消后写入调用仍为 0。
4. 确认后模拟写入调用为 1，预检及执行期间参数禁用，显示进度和完成提示。
5. 点击“继续烧录 Base 固件”后文件清空，镜像与 MCU 恢复待检查，开始按钮禁用。
6. 浏览器无控制台错误。临时模拟页面、文件及开发服务已清理。

确认分支通过模拟 IPC 检查；未实测 macOS 原生对话框外观。未打新安装包、未通过新入口实际写入 Bootloader/Base，也未执行串口、屏幕或业务启动验收。此前固件任务中的实板结果不作为本工具新入口的烧录证据。


## 追加：CubeProgrammer 2.24 探针枚举导致按钮禁用的修复

用户截图中 HEX 已通过、MCU 已匹配，但探针选项为空。现场 CLI `2.24.0+st.1` 的只读命令 `-l stlink` 实际返回：

```text
ST-Link Probe 0 :
   ST-LINK SN  : 0670FF505683655067233644
   ST-LINK FW  : V2J48M35
```

旧解析器要求编号和 SN 在同一行，且未去除 ANSI 着色码，导致漏识别。Bootloader 要求指定探针，因而开始按钮禁用。截图右上角 SN 变化消息来自 `sjzdStore` 的串口设备身份识别，与该按钮的条件独立；本次未修改该设备身份保护。

修复后解析 Probe 段及后续 SN，保留旧单行格式，并处理 ANSI、CRLF、stdout/stderr、重复记录及缺少 SN 的段。保留 Bootloader 必须指定探针的要求；唯一探针自动选中，多探针保持有效选择或等待用户选择，探针拔出后清除旧目标。界面在开始按钮旁显示禁用原因。

新增模拟 CLI 回归在修复前复现 `实际列表为空 / 预期一个探针` 的失败，修复后通过。追加验证：

| 检查 | 结果 |
| --- | --- |
| `pnpm test:flash` | 17/17 通过，包含“HEX/MCU 通过而探针为空”、单探针、多探针、探针拔出 |
| `cargo test -p flash-service --offline` | 17 通过，3 个依赖外部文件或 USB 的测试默认忽略 |
| `enumerates_real_stlink_from_environment --ignored --nocapture` | 修复后的服务真实返回 Probe 0 / `0670FF505683655067233644`，仅 USB 枚举 |
| `pnpm test:protocol` | 167/167 通过 |
| 定向 ESLint / `pnpm build` / `cargo check -p desktop --offline` | 通过，ESLint 无错误或警告，前端仍有既有大分包提示 |
| `CARGO_NET_OFFLINE=true pnpm exec tauri build --debug --bundles app` | macOS 调试应用构建成功 |
| `git diff --check` | 通过 |

调试应用位于 `target/debug/bundle/macos/NP-Tools.app`，本轮已通过原生窗口实际验证：

1. 交付烧录页识别并自动选中真实 ST-Link `0670FF505683655067233644`。
2. 选择 KZ3 → Bootloader，填写用户截图中的 `build/KZ3_F427_BOOTLOADER_V4_0_0.hex`。
3. 点击“校验镜像”，真实后端返回通过，数据范围 `0x08000000..0x08000303`。
4. “烧录 Bootloader（写入并校验）”显示为启用的橙色按钮，原生可访问性状态也不再标记 disabled。

本轮停在开始按钮已启用的状态，未点击实际烧录按钮、未触发原生确认框、未执行 MCU 连接/复位或写入，也未修改目标板程序。调试应用已打开供用户继续操作；未安装到系统应用目录，构建产物不提交。

本轮原生离线审查的 Bootloader HEX SHA-256：`a4a3f7b255efe1597b4609a20f49761eab488d6824e203d7f5b2fbd94cfe67a9`。
