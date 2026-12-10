# NP-Tools 工业硬件产品调试与配置平台 (v1.1.6)

> 基于 **Tauri v2 + Rust + Vue 3 (Vite + TypeScript) + Pinia + ECharts** 构建的高性能、跨平台（Windows / macOS）现代化工业硬件调试与产线生产配置工具。

---

## 🌟 核心功能与硬件支持

- **SJZDV3 智能现场数据采集终端**：
  - **网口与上报承载**：专用页支持静态 IP、Netty、Modbus TCP 独立开关，分列显示编辑值、EEPROM 保存值和本次运行值，保存读回后可独立重启复核，并用实际运行地址跳转两路 AI 调试。F411 禁用网络功能；F412 通过完整 NET 响应确认固件支持。未配置默认 `192.168.30.55:502` / AI247。见 [操作说明](docs/SJZDV3网口配置与ModbusTCP调试说明.md) 和 [验证记录](docs/verification/2026-11-25-SJZDV3网口配置与芯片兼容验证.md)。
  - **RS485 总线波特率**：单一全局参数，默认 9600；Modbus 页面支持读取、保存、恢复 9600 和待重启显示。`RS485:LIST` 实际读取 EEPROM，`RS485:BAUD:<速率>` / `RS485:BAUD:DEFAULT` 保存后再读回复核；UART1 仍为 115200，用户重启后再次查询确认。
  - **设备概览与出厂 SN 固化**：实时查询设备运行时间、开机次数、采样频率等，支持产线 12 位纯数字 SN 序列号手动敲入、复制粘贴、自动校验与批量流水号自动递增，开头不限（`SN:` + 12 位数字，严格定长 15 字节，重启即生效）。
  - **星闪 (NearLink / SLE) 无线网络配置**：按 `SLE_CONFIG:BEGIN/EEPROM/CHIP/END` 的同一事务 ID、payload 数量和 CRC32 校验 EEPROM/芯片快照；保存后校验 `SAVED` 回执与下一次 `revision`。当前设备地址默认取 SN 后三位（000 使用 1）；用户可通过 ADDR 保存 1..65534，EEPROM 有有效地址时优先使用。上报与下行共用有效地址，无需设置 APID。工具只保留历史 APID 回读；旧固件缺少地址配置能力时须先升级。`SLE_BRIDGE:ACK` 是唯一的实时透传状态依据，透传开启时工具会阻止 MCU 配置命令。
  - **Modbus RTU 100 点位 Data Grid 维护**：RAW/INT16/UINT16/INT32/UINT32/FLOAT32/BOOL 数据类型、字节序（ABCD/CDAB/BADC/DCBA）、寄存器长度智能纠错、行业模版一键加载与 CSV/JSON 双向导入导出；还可将已采录点位生成 `smart-edge-gateway` 固定 14 列全量导入 `.xlsx`，以 `从站地址_PLC地址` 精确匹配终端上报 JSON，点位名称保持稳定且采集间隔固定为订阅模式 `0`。`RAW_HEX` 因网关没有等价规范类型会在导出前明确拦截；`RS485_CONFIG:BEGIN/POINT/END` 通过 count/CRC32 后才更新点表，单点诊断仅接受同一 `MB_DEBUG` 事务的完整 `BEGIN/TX/RX/DATA/RESULT/END`。
  - **4G Cat.1 / MQTT 配置复核**：按完整 `4G_CONFIG` 事务读取，保存后比对 `SAVED` 和 `revision`；明确区分“读取完整但 `CONFIG_INCOMPLETE`”与“配置有效”，密码始终只按 `set/empty` 状态复核。
  - **2 路 4~20mA 模拟量输入诊断**：1Hz 动态平滑趋势图、断线/超量程/正常状态诊断、历史采样导出与硬件双色 LED 状态灯测试。
  - **系统维护与安全保护**：日志级别/上报周期修改、故障计数清零、系统软复位及 EEPROM 格式化双重二次防误触确认。
- **ST-Link 固件烧录流水线**：
  - 自动探测 `STM32_Programmer_CLI` 本地环境、支持多探针枚举、SWD 硬件复位烧录、实时分步进度追踪与产线一键流水线（烧录 $\to$ 写 SN）。
  - 分别提供 **SJZDV3 · STM32F411CEU6（默认，Device ID `0x431`）** 与 **SJZDV4 · STM32F412RET6（Device ID `0x441`）** 两个独立档案。F411 选择 `SJZDV3/build/firmware-release/SJZD_Board_V3.hex`，Flash 范围为 `0x08000000..0x0807FFFF`、SRAM 为 128 KiB；写入前核验实际芯片 ID，执行下载、校验与复位，不执行 Mass Erase。HEX 本身不含可靠的板型标识，必须选择与目标板匹配的固件。
- **通用极速串口终端**：
  - 基于 Tokio Async Actor 模型的高吞吐串口引擎，支持 33ms 数据包聚合、ANSI 颜色代码解析、标签分级过滤与零拷贝数据流录制。
- **通用 Modbus RTU / TCP 多点监视**：
  - RTU 复用已打开的公共串口并以原始二进制帧读取；TCP 由桌面后端直连指定 IPv4/端口。两种传输共用一张点位表，支持从站 ID、PLC 参考地址/PDU 零基偏移、01–04 只读功能码、数量、RAW/BOOL/16/32 位数据类型与 ABCD/CDAB/BADC/DCBA 字节/字序；轮询严格按表格顺序单在途执行，实时显示解析值、状态、耗时和 TX/RX 帧。该工作台不提供任何 Modbus 写功能；构建和本地 TCP 回环测试不等同于 RS485、以太网或现场仪表 HIL 验证。
- **通用 SSH / SFTP 文件传输**：
  - 支持密码（可留空以尝试空密码认证）或私钥认证、远端目录浏览、单文件/多文件上传、完整文件夹递归上传，以及选中的远端单文件下载。首次连接必须由操作员核对并明确确认 SHA-256 服务端主机密钥指纹；之后只接受该工具私有 `known_hosts` 中匹配的主机密钥，变更会拒绝继续连接。密码和私钥口令只存于当前页面内存，不写入本机配置或传输记录。为避免误操作，不提供远程 Shell、端口转发、目录下载或本机/远端静默覆盖；上传目录遇到无权限、符号链接、超出 10000 文件 / 4 GiB / 32 层限制时会停止并提示。单文件先写入远端临时名，成功后才提交为目标名；递归上传不是事务，失败前已完成的文件或目录不会自动回滚，需刷新远端目录核对。
- **KZ3 工艺控制器**：
  - 提供工程组态与独立的 HTTP 在线调试工作模式；可按 `project_io.yaml` 还原双 RS-485 端口、标准扩展模块和 ET703 等第三方 Profile。大点表设备在 I/O 拓扑中以摘要卡展示，悬停或键盘聚焦可查看全部已配置点的中文含义、当前值和质量。在线模式支持固定诊断、`/api/v1/project` 工程身份与点表 manifest 核对，并在连接后按 30 条一页自动采样全部北向点位，无需逐点加入监视；同时提供质量/时效判断、诊断侧栏和会话报告导出。参数调试期间可打开可拖动、缩放和收起的 I/O 拓扑伴随浮窗，浮窗共享同一调试会话和样本，不额外建立连接或轮询器。
  - 北向通信字段可继续导出工程审阅 CSV，也可生成 `smart-edge-gateway` 采集点全量导入格式的 `.xlsx`。网关 Excel 固定输出 14 列契约，按 KZ3 五位 Modicon 地址推导功能码，规范映射 `BOOLEAN/INT16/UINT16/INT32/UINT32/FLOAT`，保持 `00001` 等地址为文本，并使用 Modbus TCP Unit ID 1、1000 ms 采集间隔；导入前仍需在网关页面选中对应的 `MODBUS_TCP` 设备并备份原点表。
  - 提供独立的 UART1 设备初始化与维护工作台：固定 `115200 8N1`，结构化配置生产 SN、Ethernet、星闪 SLE、Cat.1/MQTT、Edge TCP 和调试日志；支持写前校验、写后查询、RUN/SAVED 对照、SLE 多层生效状态及会话记录导出。Ethernet 重启后只能由 `SAVED_*` 回读值生成单一 HTTP 复连候选，不扫描网络；Edge TCP 的 `ONLINE` 仅表示固件客户端状态，不等同于网关路由或现场业务验收。
  - 星闪地址查询时同时读取生产 SN 与 SLE 参数：默认回填 SN 后四位，已有显式地址优先；允许输入 `1..2047` 手动避开同网地址冲突，输入 `0` 恢复跟随 SN。界面分别展示实际地址与已保存地址，写前按固件范围校验。
  - 维护页提供 **程序 OTA**：选择工程签名 BIN → 查询并核对当前串口设备 → 确认烧录。复用已连接的 UART1（115200 8N1），显示传输、设备验签、激活和重启后的安装/运行结果；升级期间独占串口，激活只发送一次，重启后静默 8 秒再只读确认。文件结构、SHA-256 和 Base 契约在下发前检查，签名由设备验证；不会自动清零数据、补发退出维护或覆盖未结束的安装事务。详见 [KZ3 串口 OTA 使用与验证](docs/verification/2026-12-08-KZ3串口OTA入口.md)。
  - YAML 导入兼容既有 `kz3-project-io/v3` 和 PLC IDE 的 `kz3-iec-project-io/v1`。IEC 工程按 `bindings` 与活动 `northbound.layout` 生成调试视图，保留点名、描述、地址、类型、范围、单位与持久化策略；导入后进入在线调试，未连接时也可查看点表。IEC 组态仍在 PLC IDE 编辑，默认值和扫描周期不从单份 YAML 猜测，导出保留原文件字节；无需修改 Base 或 SDK。
  - 配套本次 `OTA_DEV` 互斥 Base 时，星闪、4G、TCP 直连三选一：保存无线模式会关闭 TCP，启用 TCP 后重启会关闭无线；参数更新不切换通道。这里的 TCP 直连特指 Edge TCP / Netty，HTTP 和 Modbus TCP 服务及原有写入门禁保持不变。维护页在模式保存后回读两组并显示当前/下次启动选择，旧 Base 未关闭 TCP 或仍同时运行无线时明确提示，保存后需安全重启复核。
  - 当前 `KZ3_F427_SLE_V1` 的 `TCP_NETTY` 固件分支不提供旧版 `@CFG,IO,*` 系统角色命令；工具已收敛为当前支持的 `@CFG,EDGE,*`。详见 [SJZDV3 与 KZ3 F427 调试兼容性核查](docs/SJZDV3与KZ3_F427_SLE_V1调试兼容性核查.md)。
  - 仅当工程 ID、版本、manifest 算法/hash、点数匹配，且健康、无 active fault、操作员信息和 10 分钟显式许可均满足时，才允许 BOOL/FLOAT/U32 parameter 与 BOOL 单次 command（含累计运行时间清零）受控写入。U16/I16/I32、`point.*`、`state.*` 和物理 I/O 保持禁用；HTTP 缺少 CAS、request ID、认证和 TLS，失败不重试。任何工具端接口都不代表 HIL 或现场验证通过。使用前阅读 [KZ3 在线调试工具交付与现场使用说明](docs/KZ3在线调试工具交付与现场使用说明.md)。
- **STM32F407/F427 双星闪级联协调器**：
  - 提供 USART1 `115200 8N1` 设备识别与 `@STATUS` 周期监视，分别展示两颗 Radio 的角色、状态机、STA/READY、观测地址和错误计数，以及路由、点缓存、同步和 Ethernet 摘要。
  - 支持五类 EEPROM owner 和 `DeviceCapability0..31` 的读取、严格 schema 校验、草稿导入导出、单槽确认写入与读回；owner 重启后进入 30 秒恢复窗口，只重开本次已知串口、不扫描端口，恢复后自动复核。
  - 每次有效 `@STATUS` 读取保留最多 300 条本机时间线，并导出已定义字段的结构化差异；路由/邻居明细和跨设备网络台账仍需要固件接口。
  - 支持同步规则的 16 条规则/128 条映射/32768 B 预检、规范化、CRC32 与精确 `@SYNC BEGIN/COMMIT` 上传；上传后只用现有 `@STATUS` 核对规则数和 JSON 长度摘要。当前固件未提供 `@SYNC GET` 或等效完整读回，摘要匹配不被标为 Flash 内容一致。Radio 深度观测、跨设备台账和专家 GDB 仍依赖固件协议/现场工艺扩展，详见 [双星闪协调器桌面工具需求与当前集成说明](docs/STM32F407-F427双星闪协调器桌面工具需求与当前集成说明.md)。

---

## 💻 Windows 平台环境搭建与打包指南

在 Windows 10 / Windows 11 (x64 / ARM64) 系统上从零编译和打包本工具，需配置以下编译依赖。

### 1. 基础依赖环境清单

| 依赖项 | 最低版本要求 | 作用说明 | 推荐安装方式 |
| :--- | :--- | :--- | :--- |
| **C++ 构建工具 (MSVC)** | VS 2022 Build Tools (v143+) | Rust 底层 C/C++ 链接库与 Windows API 支持 | Visual Studio Installer |
| **Rust 工具链** | 1.78.0+ (stable-msvc) | Tauri 核心桌面后端编译 | `rustup` |
| **Node.js** | 18.18.0+ / 20.x+ (LTS) | 前端 Vue 3 + Vite 构建环境 | `winget` 或官网下载 |
| **pnpm** | 8.0.0+ | 前端包管理器（高效扁平依赖） | `npm install -g pnpm` |
| **WebView2 Runtime** | Evergreen (Win10已内置) | 桌面端 Chromium UI 渲染内核 | Win10 1803+ / Win11 自带 |
| **STM32CubeProgrammer** *(可选)* | 2.14.0+ | 产线固件烧录功能依赖 CLI 工具 | ST 官方安装包 |

---

### 2. 详细安装步骤 (Windows)

#### 步骤 1：安装 Visual Studio C++ 构建工具 (必须)
Rust 在 Windows 下编译需要 MSVC 编译器与 Windows SDK：
1. 下载并运行 [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)。
2. 在安装工作负载界面中，勾选 **“使用 C++ 的桌面开发” (Desktop development with C++)**。
3. 确保右侧已选中：
   - MSVC v143 - VS 2022 C++ x64/x86 生成工具
   - Windows 10 SDK 或 Windows 11 SDK
4. 点击“安装”并等待完成。

> 💡 **通过 Windows 终端 (PowerShell 管理员) 一键安装**：
> ```powershell
> winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools;includeRecommended"
> ```

#### 步骤 2：安装 Rust 工具链
1. 访问 [https://rustup.rs](https://rustup.rs) 下载 `rustup-init.exe` 并运行。
2. 提示选择安装模式时，直接回车选择 `1) Proceed with installation (default)`。
3. 安装完成后，重启 PowerShell 终端，执行以下命令验证：
   ```powershell
   rustc --version
   cargo --version
   ```

#### 步骤 3：安装 Node.js 与 pnpm
1. 访问 [Node.js 官网](https://nodejs.org/) 下载并安装 LTS 版本。
2. 打开终端，全局安装 `pnpm`：
   ```powershell
   npm install -g pnpm
   ```
3. 验证安装：
   ```powershell
   node -v
   pnpm -v
   ```

---

### 3. 项目获取与 Windows 端打包

```powershell
# 1. 克隆代码仓库
git clone https://codeup.aliyun.com/69e73307ed93e361ad3c3005/Iot/np-tools.git
cd np-tools

# 2. 安装前端项目依赖
pnpm install

# 3. 本地开发与联调 (启动带有热重载的桌面窗口)
pnpm tauri dev

# 4. 编译打包 Windows 安装包 (.exe / NSIS)
pnpm tauri build
```

#### 打包输出产物路径：
编译完成后，可在以下路径获取独立的 Windows 安装程序：
- **NSIS 一键安装包**：`src-tauri\target\release\bundle\nsis\NP-Tools_1.1.6_x64-setup.exe`
- **单文件便携可执行程序**：`src-tauri\target\release\np-tools.exe`

---

### 4. Windows 硬件运行环境与驱动说明

在 Windows 电脑上连接 SJZDV3 或 ST-Link 硬件时，请确保安装了对应的 USB 驱动：

1. **USB 转串口驱动（二选一）**：
   - **CH340 / CH341**：若调试板使用沁恒芯片，需安装 [CH341SER.EXE](http://www.wch.cn/downloads/CH341SER_EXE.html)。
   - **CP2102 / FTDI / CDC-ACM**：Win10/11 通常已自带驱动；插上后在“设备管理器 $\to$ 端口 (COM 和 LPT)”中显示为 `COM3`、`COM4` 等。
2. **ST-Link 烧录器驱动**：
   - 安装 STM32CubeProgrammer 时会自动附带安装 `ST-Link USB Driver`。
   - 默认 CLI 执行文件路径为：`C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe`。
   - 建议将上述路径添加至 Windows 系统环境变量 `PATH` 中。

---

## 🛠️ Windows 常见编译问题排查 (FAQ)

### Q1: 运行 `pnpm` 或脚本时提示 `禁止运行脚本 (PSSecurityException)`？
**解决办法**：在管理员 PowerShell 中执行以下命令开放执行策略：
```powershell
Set-ExecutionPolicy RemoteSigned -Scope CurrentUser
```

### Q2: 编译时报错 `error: linker 'link.exe' not found`？
**解决办法**：说明电脑未正确安装 Visual Studio C++ 构建工具或未配置环境变量。请参考上述步骤 1 重新安装并确保勾选了 Windows SDK。

### Q3: 为什么 Windows 上无法打开某些 COM 串口？
**解决办法**：
- 检查该串口是否被其他串口助手（如 SSCOM、XCOM）占用；
- 确认是否已正确安装 CH340 或 CP210x 驱动；
- 在 NP-Tools 软件中点击右上角“刷新串口列表”并重新选择对应 COM 口。

---

## 📁 整体项目架构

```
np-tools/
├── src/                  # Vue 3 前端源码 (Composition API, Pinia, Router)
│   ├── api/              # Tauri IPC 接口封装与后端桥接
│   ├── assets/           # 应用静态资源、Logo 与图标
│   ├── components/       # 业务组件 (CustomSelect, Modal, GlobalSerialBar)
│   ├── router/           # 路由配置
│   ├── stores/           # Pinia 全局状态 (serialStore, sjzdStore, flashStore)
│   ├── types/            # 核心 TypeScript 类型定义 (Modbus, SLE, DevInfo)
│   └── views/            # 产品线页面与调试视图
│       ├── devices/sjzdv3/  # SJZDV3 采集终端视图 (概览/星闪/Modbus/维护)
│       ├── FlashView.vue    # ST-Link 固件烧录视图
│       ├── ModbusDebuggerView.vue # 通用 Modbus RTU / TCP 多点监视工作台
│       ├── SshSftpView.vue  # SSH / SFTP 远端文件浏览与传输工作台
│       ├── SerialView.vue   # 通用极速串口终端视图
│       └── SettingsView.vue # 系统全局偏好设置
├── src-tauri/            # Tauri 桌面端主程序 (Rust)
│   ├── capabilities/     # Tauri 2 窗口与系统权限沙箱配置 (default.json)
│   ├── icons/            # 全平台透明背景应用图标 (.ico, .icns, .png)
│   ├── src/lib.rs        # Tauri 命令注册与事件分发中枢
│   └── tauri.conf.json   # 桌面端窗口尺寸、标题栏样式与打包配置
├── crates/               # Rust 核心模块与子系统 Crates
│   ├── serial-core/      # 高吞吐串口通信引擎 (Tokio Async, Actor 模型)
│   ├── device-protocol/  # SJZDV3 现场协议编解码与 SLE/Modbus 正则比对
│   ├── flash-service/    # STM32_Programmer_CLI 子进程调度与进度解析
│   └── app-types/        # 跨模块共享 Rust 数据结构定义
├── docs/                 # 需求规格说明书与架构设计文档
├── package.json          # 前端依赖与构建命令
├── Cargo.toml            # Rust 工作区配置
└── vite.config.ts        # Vite 打包配置
```


### KZ3当前固件配套（2026-10-30）

已修复配置导入导出丢字段/零值改写、i32点表算法、型号/SN/schema及OTA已确认包状态与写入许可联动。
61个工程导出后均通过当前SDK生成器；操作与限制见[交付说明](docs/KZ3在线调试工具交付与现场使用说明.md)。
新增OTA能力仅限会话外只读预检，未提供工程BIN上传UI；实板与现场验收待执行。

本轮配套目标为上级固件仓库的OTA_DEV / Base 3.5.0、工程ABI2路径；早期TCP_NETTY核查记录不替代该OTA契约。
提交前复审补齐URL绑定、类型别名、YAML异常输入与证据保留边界，协议92项、Rust HTTP6项和61工程生成复验通过。

### KZ3 身份预检兼容（2026-11-23，v1.1.2）

修复将正常生产型号 `KZ3-203` 误判为不支持的问题，同时保留既有 `KZ3-F427`；不变更 Base、SDK、UART1/HTTP 的 SN 工作空间流程或 OTA/写入门禁。失败日志明确指出型号、板型、SN、MCU 或 I/O 数量中的具体不匹配项。实际设备只读连接完成身份/OTA 预检与当前双泵 49 点采样，未执行业务写入。

### 写入弹窗轮询交互（2026-11-23，v1.1.3）

修复“触发一次”和“确认写入”随后台身份查询反复禁用、闪烁及难以点击的问题。查询进行中保留已验证身份，查询失败仍立即上锁；点击后继续等待在途轮询、重新预检与核对许可，再单次提交。命令、BOOL、U32、FLOAT、掉电保持参数及 HOLD 阻断回归通过，协议测试 126/126；实际浏览器使用离线模拟设备验证，没有向真实控制器写入。

### v1.1.4（2026-12-01）

- KZ3 增加“无无线模组”配置与运行状态展示。选择 NONE 时保留 Edge TCP 开关；仅使用 Modbus TCP 时需关闭 Edge。
- SJZ 终端增加网口配置回显、F411/F412 能力识别、关闭主动上报与模块状态回读；上报方式切换集中到网络参数上方。
- Modbus TCP 支持虚拟 Unit 250，RTU 继续限制从站地址为 1..247。
- 补充控制器与数据采集终端操作手册。推送 `v1.1.4` 标签后，由 GitHub Actions 构建 Windows、macOS Apple Silicon 和 macOS Intel 安装包。

### v1.1.5（2026-12-08）

- KZ3 UART1 维护页新增“程序 OTA”：选择工程签名 BIN、核对设备、传包、设备验签、激活安装与重启后的运行确认。
- 增加文件/契约校验、升级期间串口独占、单次激活与 8 秒启动静默；超时、同包重装和已安装未运行分别报告，保留会话导出。
- 包含 KZ3 Bootloader 独立分区烧录入口、CubeProgrammer 多探针识别与禁用提示修复，以及星闪地址回填/手动配置修复。
- 发布标签 `v1.1.5`，由现有 GitHub Actions 构建 Windows、macOS Apple Silicon 和 macOS Intel 安装包。实板 UART OTA 仍待验证。

### v1.1.6（2026-12-10）

- 修复首次程序安装被“恢复失败”状态禁用的问题：允许设备从空白升级记录或恢复失败的可重装状态通过正常 OTA begin 初始化并安装工程。
- 界面按钮与上传前检查共用同一状态判断；保留正在接收、已验签候选、已提交安装、恢复与异步数据事务的阻断。
- 增加全新设备、无工程和恢复失败的界面/完整上传回归；“待安装 / 可重装”状态提供明确操作提示。
