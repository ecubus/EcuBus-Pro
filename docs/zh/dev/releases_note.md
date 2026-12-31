# EcuBus-Pro 发布说明

## 0.8.71

自 v0.8.70 以来的变更

- **CANopen 破坏性变更** — Worker 脚本现使用 CANopen v8 API。已移除针对旧脚本的兼容层。请按照[迁移指南](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md)更新受影响的脚本。 ([#505](https://github.com/ecubus/EcuBus-Pro/pull/505)、[#508](https://github.com/ecubus/EcuBus-Pro/pull/508))
- **回放现仅支持离线模式** — 回放在本地提供帧数据而不会在总线上传输，即使项目保存时启用了在线回放也是如此。 ([#506](https://github.com/ecubus/EcuBus-Pro/pull/506))
- **LIN 日志** — 在 Trace 中打开 LIN 以及混合 CAN/LIN 的 ASC 日志。回放按总线和通道路由帧，并保留 LIN 时序和校验和。
- **J1939** — 从实时流量或粘贴的 CAN 帧中查看当前激活（DM1）和先前激活（DM2）的故障。粘贴的捕获数据与实时故障历史保持分离。 ([#507](https://github.com/ecubus/EcuBus-Pro/pull/507))
- **XCP** — 在数据、图表、仪表和面板中显示来自 XCP 读取的标量 A2L 信号以及映射的 DAQ 采样。
- **CAN** — 从交互面板或使用脚本中的 `startPeriodicCan`，在 ISO-TP 下载的同时调度周期性帧。
- **网络** — 搜索树、平移和缩放画布、保存布局，并通过卡片控制节点、记录器和回放。 ([#510](https://github.com/ecubus/EcuBus-Pro/pull/510))
- **日志记录** — 修复了 Vector CAN 捕获以及 ASC/BLF 回放中的帧处理问题。实时 ASC 导出现在包含缓冲帧和测量开始时间。 Trace 还防止空导出以及重复使用已清除的数据。 ([#506](https://github.com/ecubus/EcuBus-Pro/pull/506))
- **CAN 时序** — 修复了 Kvaser 和 Vector 适配器上的比特率设置，并增加了对无效位时序的检查。 ISO-TP 现在可以处理在首次发送确认之前到达的流控帧。 ([#507](https://github.com/ecubus/EcuBus-Pro/pull/507))
- **LIN** — 修复了 LinCable 从节点响应的增强校验和计算，改为使用受保护标识符。
- **代理支持** — 登录、令牌刷新和插件市场下载现在使用 Electron 的代理设置。 ([#511](https://github.com/ecubus/EcuBus-Pro/issues/511))
- **构建** — PostHog 分析现可在构建时配置。

## 0.8.70

自 v0.8.69 以来的变更：

- feat(xcp)：新增 Rust N-API A2L 解析器、查看器、worker API 及示例（[#503](https://github.com/ecubus/EcuBus-Pro/pull/503)）
- fix(vector)：通过活动总线能力检测 LIN 和 CAN 附加总线（[#501](https://github.com/ecubus/EcuBus-Pro/pull/501)）（[#502](https://github.com/ecubus/EcuBus-Pro/pull/502)）
- feat(attach)：共享会话附加模式——AI 可加入正在运行的 GUI 会话（[#500](https://github.com/ecubus/EcuBus-Pro/pull/500)）
- feat(mcp)：新增 MCP 服务器，用于 AI 驱动的 ECU 测试（[#499](https://github.com/ecubus/EcuBus-Pro/pull/499)）
- 修复构建
- feat(cli)：增强项目脚本的构建流程与日志记录
- fix(build)：为计划测试节点提供必需的 children 数组
- fix(cli)：与 GUI 共享测试选择和串口打开功能
- feat(xcp)：新增 XCP 主站、XCPlite 覆盖及连接 UI（[#432](https://github.com/ecubus/EcuBus-Pro/pull/432)）
- fix(panel)：使选框与拖拽坐标对齐（[#496](https://github.com/ecubus/EcuBus-Pro/pull/496)）
- feat(can)：新增 CSS Electronics CANsub 设备支持（[#495](https://github.com/ecubus/EcuBus-Pro/pull/495)）
- docs(lincable)：在国际购买选项中新增 Tindie 链接（[#494](https://github.com/ecubus/EcuBus-Pro/pull/494)）
- fix(log)：在 globalStop 和测试停止时等待所有 logger 完成完全异步刷新
- feat(ostrace)：增强 OS trace 解析、时间线概览及时序分析
- feat(worker)：新增 ASC/BLF 日志记录 API 并修复测试生命周期钩子

## 0.8.69

自 v0.8.68 以来的变更：

- feat(can)：新增 Renode External Control CAN/CAN-FD 客户端，并移除 Simulate CAN JSON-RPC 服务器
- feat(app)：支持同时运行多个 EcuBus-Pro 实例，具备隔离会话、OAuth 路由和持久化主题偏好
- fix(cli)：修复 CLI 生产构建中的 nodeCan 导入问题
- feat(network)：接入 Node Active 启用/禁用控制（[#491](https://github.com/ecubus/EcuBus-Pro/pull/491)）
- fix(cantp,uds)：修复 ISO 15765-2 接收问题以及 ISO 14229-2 P2（在 SF/FF 处停止），针对 [#487](https://github.com/ecubus/EcuBus-Pro/pull/487)（[#488](https://github.com/ecubus/EcuBus-Pro/pull/488)）

## 0.8.68

自 v0.8.67 以来的变更：

- fix(can-ia)：发送数据库帧时保留原始数据编辑（[#484](https://github.com/ecubus/EcuBus-Pro/pull/484)）
- feat(replay)：改进 asc 和 blf 日志记录（[#486](https://github.com/ecubus/EcuBus-Pro/pull/486)）
- docs(cdd)：将内置的 cddtools 指向其源代码提交（[#485](https://github.com/ecubus/EcuBus-Pro/pull/485)）
- fix(replay)：当通道映射中缺少日志通道时发出警告（[#483](https://github.com/ecubus/EcuBus-Pro/pull/483)）
- feat(cdd)：添加只读故障码表以及用于读取 DTC 请求的 DTC 选择（[#482](https://github.com/ecubus/EcuBus-Pro/pull/482)）
- feat(worker)：为 runUdsSeq 添加可选的进度回调（[#478](https://github.com/ecubus/EcuBus-Pro/pull/478)）
- fix(test)：显示每个用例的日志而不清空终端（[#477](https://github.com/ecubus/EcuBus-Pro/pull/477)）
- refactor(panel)：将面板存储在项目文件中并移除 .ecpanel 文件（[#475](https://github.com/ecubus/EcuBus-Pro/pull/475)）
- fix(panel)：在编辑器窗口中打开绑定对话框并修复 README 文档链接（[#473](https://github.com/ecubus/EcuBus-Pro/pull/473)）
- fix(test)：在测试仍在运行时流式输出控制台输出（[#472](https://github.com/ecubus/EcuBus-Pro/pull/472)）
- fix(can-ia)：在交互窗口打开时保持剪贴板按键可用（[#471](https://github.com/ecubus/EcuBus-Pro/pull/471)）
- fix(panel)：保持滑块、路径和数值草稿与接收到的值同步（[#470](https://github.com/ecubus/EcuBus-Pro/pull/470)）
- docs(panel)：将面板示例添加到 PANEL 目录并更新 readme 截图（[#467](https://github.com/ecubus/EcuBus-Pro/pull/467)）
- fix(panel)：在测量开始前忽略变量写入（[#466](https://github.com/ecubus/EcuBus-Pro/pull/466)）
- 在测试日志中分组每个用例并从树中高亮显示（[#465](https://github.com/ecubus/EcuBus-Pro/pull/465)）
- fix(ipc)：增强构建和全局启动进程中的错误处理
- 更新 support.md（[#464](https://github.com/ecubus/EcuBus-Pro/pull/464)）
- fix(test)：为重复的测试名称显示状态和持续时间（[#463](https://github.com/ecubus/EcuBus-Pro/pull/463)）
- feat(panel)：新增自由布局面板并记住取值选项（[#450](https://github.com/ecubus/EcuBus-Pro/pull/450)）
- 从 Simulate CAN 提供 PC MCAL JSON-RPC（[#459](https://github.com/ecubus/EcuBus-Pro/pull/459)）
- fix(can)：跨物理地址和功能地址暂停 tester present（[#458](https://github.com/ecubus/EcuBus-Pro/pull/458)）
- fix(test)：阻止 Node 24 跳过 test_simple 中的每个测试（[#457](https://github.com/ecubus/EcuBus-Pro/pull/457)）
- feat(slcan)：支持 WeAct Studio USB2CANFD V2 固件（[#456](https://github.com/ecubus/EcuBus-Pro/pull/456)）
- feat(doip)：新增可选的 OEM 专用路由激活字段（[#453](https://github.com/ecubus/EcuBus-Pro/pull/453)）
- 更新 support.md

## 0.8.67

自 v0.8.66 以来的变更：

- fix(logging): 防止多设备日志中的丢帧 by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/420
- fix(cli): 打包 vsomeip worker，使 SOME/IP 测试可无头运行 by @muchbt in https://github.com/ecubus/EcuBus-Pro/pull/423
- fix(logging): 配置日志目标和文件名 by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/421
- 修复大 UDS 传输期间 Peak ISO-TP 不稳定的问题 (#425) by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/426
- docs: 向 AGENTS.md 添加 Cursor Cloud 专用设置说明 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/429
- fix(logging): ASC 扩展帧 ID 补上末尾 x by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/430
- 添加 Cloud Agent 开发环境配置 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/431
- feat(cli): 用于 PC MCAL-CAN 的 JSON-RPC 服务器 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/424
- fix(cdd): 在 cddtools 上重建 CDD 导入，正确读取字段值 (#422) by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/434
- fix(odx): 接受以 0x 前缀写入的字节字段，并从文档中读取 comparams (#422) by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/437
- 来自 @frankie-zeng 的新 Crowdin 翻译 in https://github.com/ecubus/EcuBus-Pro/pull/433
- feat(ldf): 当通用 LIN 版本变更时同步节点 Protocol by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/438
- feat(lini): 为调度帧 Active 列添加全选/取消全选 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/442
- 将 Electron 升级至 44 并使用内置窗口状态持久化 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/443
- feat(graph): 在单个时间轴上叠加多个变量 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/445
- fix(worker): 在 worker 脚本包中暴露 linStartScheduler by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/447

## 0.8.66

自 v0.8.65 以来的变化：

- [功能]：为 PC MCAL-CAN（C）驱动程序添加 `ecb_cli rpc` JSON-RPC 2.0 服务器
- [功能]：GUI JSON-RPC 网关 — 外部 `Can.Write` 作为 Tx 传输至实时设备
- [opt]: 网络中的可选串口
- 修复设备处理和 CANLE 帧定义一致性，由 @zhangjiance 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/383
- 增强原始数据编辑器，增加自动聚焦、工具提示和上下文菜单，由 @zhangjiance 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/386
- fix(cdd): 改进测试仪接口导入，由 @EclipsedWing 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/387
- 修复在测试配置中运行选定的测试用例，由 @EclipsedWing 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/391
- feat(serial): 添加串口 (UART) 硬件设备，支持脚本和跟踪集成。由 @crazy0104 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/399
- 修复 Vector LIN 初始化失败，由 @EclipsedWing 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/401
- 修复 LDF 解析器中可选通道名称的处理，由 @EclipsedWing 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/402
- 修复通过总线类型过滤 Vector CAN/LIN 通道，由 @EclipsedWing 完成，参见 https://github.com/ecubus/EcuBus-Pro/pull/404

---

## 0.8.65

自v0.8.64以来的变更：

- [bug]: 修复脚本LIN信号触发
- [opt]:添加UDS序列和服务重复 #350
- [fix]: 为渲染器导入添加缺失的'src'路径别名 "#352"
- [feat]: macOS支持、BLF回放读取器和网络拓扑增强 "#347"
- [bug]: 修复日志变更UDS服务
- [bug]:修复序列排序 #346
- [bug]：修复 report.js 中的模块导入
- [bug]：在 IPC 处理程序中实现带有数据更新逻辑的变量设置 #327
- [bug]：修复面板图像无法显示本地图像
- [opt]：优化面板 LED，允许自定义 SVG
- [bug]：修复插件脚本路径问题
- [feat]:由@lixiaoxie在 https://github.com/ecubus/EcuBus-Pro/pull/354 实现的带详情面板的拖放BLF/ASC解析
- [feat]:由@crazy0104在 https://github.com/ecubus/EcuBus-Pro/pull/376 添加的CAN-TP工作者API和can_tp示例
- [opt]:\* 由@zhangjiance在 https://github.com/ecubus/EcuBus-Pro/pull/379 重构Candle功能并增强时序特性

---

## 0.8.64

自 v0.8.63 以来的变更：

- [bug]: 修复report.js中的模块导入
- [bug]:在IPC处理器中实现带有数据更新逻辑的变量设置 #327
- [bug]: 修复面板图像无法显示本地图像
- [opt]: 优化面板LED，允许自定义SVG
- [bug]: 修复插件脚本路径问题
- [feat]：SOME/IP 功能已完成，[详情](https://app.whyengineer.com/docs/um/someip/)
- [feat]：由 @crazy0104 在 #328 中添加 CDD 解析

---

## 0.8.63

自 v0.8.62 以来的变更：

- [功能]:新增CANopen API
- [缺陷]: 修复日志记录器空日志文件
- [优化]: 优化脚本API导入
- [缺陷]: 修复UDS作业未找到问题

---

## 0.8.62

自v0.8.61以来的变更:

- [bug]:修复无 nodeAttr 时的 ldf 解析
- [example]:添加 can fuzz 示例
- [feat]:添加来自 can-hax 的 fuzz api 参考
- [feat]: 在跟踪窗口中添加计数显示
- [bug]:修复 dbc 文件其他编码
- [bug]:修复信号读取中的无符号 32 位值处理。
- [replay]: 将数据库信息附加到回放帧
- [uds]:添加 odx 解析和导入功能

---

## 0.8.61

自 v0.8.60 以来的变更：

- [base]:集成 Python
- [base]:优化使用 python-canmatrix 替代原始 dbc 解析器；所有 CAN 数据库需重新导入
- [base]: 新增代理技能生成
- [base]:新增 CAN 回放功能（离线模式），仅支持 asc 格式日志文件
- [cli]: 新增支持代码压缩的构建功能
- [api]:新增带信号的 CAN 报文代理
- [base]:新增 LIN asc 格式记录器
- [ui]: 在硬件设置页面新增通道号显示
- [logger]:新增 LIN asc 记录器

---

## 0.8.60

从 v0.8.59 到 v0.8.60 的变更：

- [api]：新增 linBaudRateCtrl API，[详情](https://app.whyengineer.com/scriptApi/functions/linBaudRateCtrl.html)
- [base]：修复插件设置不存在的问题
- [base]：新增多语言支持，zh-CN 语言已在 [插件市场](https://app.whyengineer.com/docs/plugin/) 发布

---

## 0.8.59

从 v0.8.58 到 v0.8.59 的更改：

- [plugin]: 新增自定义插件下载路径功能
- [can]: 修复周期定时器不更新数据的问题
- [lin]: 修复 LIN 诊断调度延迟问题
- [plugin]: 修复插件路径包含特殊字符的问题
- [script]: 新增串口脚本 API

---

## 0.8.58

从 v0.8.57 到 v0.8.58 的更改：

- [feat]: 添加日志文件选择
- [bug]:修复 cli pnpm 尝试查找 node
- [bug]:修复 ecb 文件读取使用其他编码
- [feat]: 移除面板组组件
- [opt]:在 UDS 服务中添加 hex 和 s19 内置功能
- [feat]:添加 setVars API
- [bug]:修复 Vector 周期发送失败 (#256)
- [bug]:修复普通节点无法访问 UDS 服务
- [bug]:修复 DBC 文件物理值计算当存在 vt 时

---

## 0.8.57

从 v0.8.56 到 v0.8.57 的变更：

- [bug]：修复 LIN CAN 发送 ID 0
- [bug]：修复无子功能时参数保存错误
- [opt]：优化消息窗口以获得出色性能
- [opt]：重构 EcuBus 工作池，所有节点脚本需重新构建
- [example]：添加 CAN E2E 示例
- [opt]：优化 CAN TP ID 检查
- [bug]：修复脚本 LIN CAN 数据未缓冲
- [bug]：修复 SA DLL CMake 模板
- [bug]：修复从数据库获取 CAN 长度错误
- [feat]：更新许可证为 Apache
- [opt]：记录带时间戳的日志文件名
- [bug]：修复脚本无法获取正确信号值
- [feat]：添加 PEAK 周期发送 CAN 能力
- [feat]：添加 Vector 周期发送 CAN 能力
- [feat]：添加 Kvaser 周期发送 CAN 能力
- [opt]：使用 mitt 替换自研事件总线
- [opt]：优化图形大数据
- [opt]：优化示例图像显示
- [opt]：优化图形工具提示和步进控制
- [opt]：向内部数据数组添加 UUID
- [bug]：修复序列状态索引错误
- [feat]：添加多路追踪
- [feat]：添加 LIN 自动寻址示例
- [opt]：在追踪窗口中将精度从毫秒改为微秒
- [bug]：修复脚本中变量未改变
- [opt]：允许相同子功能带抑制
- [feat]：添加插件能力 [详情](https://app.whyengineer.com/docs/um/plugin/plugin.html)
- [feat]：添加 OSEK OS 追踪能力 [详情](https://app.whyengineer.com/docs/um/osTrace/)

---

## 0.8.56

从 v0.8.55 到 v0.8.56 的变更：

- [功能]：启动时添加自动构建脚本
- [缺陷]：修复 UDS TesterPresent 无法设置为 0x80
- [缺陷]：修复 CAN DBC 值未定义问题
- [功能]：添加 CAN 统计信息 sentCnt 和 recvCnt
- [功能]：添加高精度定时器

---

## 0.8.55

从 v0.8.54 到 v0.8.55 的变更：

- [功能]：在 https://github.com/ecubus/EcuBus-Pro/pull/197 中添加 archLinux 构建，由 @taotieren 贡献
- [缺陷]：修复 API runUdsSeq 无法正确运行序列的缺陷
- [功能]：基础 SOME/IP 功能就绪，[详情](https://app.whyengineer.com/zh/docs/um/someip/)
- [API]：添加 getSignal API
- [API]：添加 onSignal API

---

## 0.8.54

从 v0.8.53 到 v0.8.54 的变更：

- [更新] 在 https://github.com/ecubus/EcuBus-Pro/pull/194 中为 candle 添加显示版本信息，由 @RCSN 贡献
- [缺陷]：修复脚本构建未复制 \*.node 文件
- [缺陷]：修复日志清除过程，该过程导致某些初始化日志被清除
- [示例]：添加 NSUC1612_LIN_OTA 示例
- [缺陷]：修复 CRC 错误

---

## 0.8.53

从 v0.8.52 到 v0.8.53 的变更：

- [API]：添加 LIN 电源控制 API
- [优化]：优化 trace 性能
- [优化]：优化 trace UDS 实例和方向
- [优化]：移除 UDS 最大缓冲区大小限制
- [优化]：在 https://github.com/ecubus/EcuBus-Pro/pull/191 中为 Candle 设备添加 CAN 错误报告，由 @RCSN 贡献

---

## 0.8.52

从 v0.8.51 到 v0.8.52 的变更：

- [功能]：添加文件记录器
- [缺陷]：修复 Linux 中缺少 esbuild
- [优化]：优化 LIN TP 调度方法
- [优化]：优化 ecb_cli test 子命令

---

## 0.8.51

从 v0.8.50 到 v0.8.51 的变更：

- [缺陷]：修复 DBC Motorola 信号数据解析
- [优化]：优化 LinCable 错误显示
- [优化]：优化 lin_conformance_test 示例
- [优化]：初始化 SAE J2602 测试示例

---

## 0.8.50

从 v0.8.49 到 v0.8.50 的变更：

- [优化]：由 @NiiMER 在 #3c673a4 中为每个文件添加新行
- [功能]：在覆盖模式下添加 trace ID 过滤器和增量时间
- [优化]：优化测试 beforeEach 和 afterEach 以及日志显示
- [优化]：添加中文文档
- [功能]：PWM 输出，由 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/176 中贡献
- [优化]：添加 socket 清除
- [缺陷]：修复 Vector CAN 时间戳不连续
- [功能]：LinCable 添加 PWM 输出能力
- [优化]：允许不访问 Vector 通道
- [缺陷]：修复服务配置页面中的输入问题

---

## 0.8.49

从 v0.8.48 到 v0.8.49 的变更：

- [缺陷]：修复 parseInt 返回负值
- [缺陷]：修复面板视图数据更改流程
- [优化]：允许功能地址返回
- [优化]：优化 LDF 解析
- [缺陷]：修复 LIN LDF 逻辑值显示错误
- [功能]：添加 gs_usb(candle) 支持

---

## 0.8.48

从 v0.8.47 到 v0.8.48 的变更：

- [优化]：优化消息左对齐
- [缺陷]：修复内存泄漏
- [功能]：添加 SecureAccessGenerateKeyEx 和 SecureAccessGenerateKeyExOpt 内置脚本
- [缺陷]：修复 LDF/DBC 解析问题
- [优化]：优化网络中的测试节点
- [优化]：优化 LIN LDF 解析

---

## 0.8.47

从 v0.8.46 到 v0.8.47 的变更：

### 重点内容

**[EcuBus LinCable](https://app.whyengineer.com/docs/um/hardware/lincable.html)** – 用于汽车开发的 USB 转 LIN 适配器 **已发布**！

特性：

- 故障注入和一致性测试
- 高级 LIN 协议支持
- 跨平台和软件集成
- 用于二次开发的开放通信协议
- DFU 固件更新支持

### 其他变更

- [缺陷]：修复 Vector LIN 主节点无法接收，由 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/169 中贡献
- [功能]：运行单个测试用例就绪
- [缺陷]：修复获取供应商失败
- [优化]：优化不同平台供应商
- [优化]：优化 SLCAN 时间戳和 CANFD

---

## 0.8.46

从 v0.8.45 到 v0.8.46 的变更：

- [bug]：修复 fc 多次发送问题
- [feat]：添加 slcan can can-fd @frankie-zeng 在 https://github.com/ecubus/EcuBus/pull/165
- [bug]：修复 dbc 解析信号名包含整数字符串
- [bug]：修复测试日志重叠
- [bug]：通过 isTest 修复 nodeitem 流控制
- [opt]：使 secureAccess 仅在 Windows 中工作 @frankie-zeng 在 https://github.com/ecubus/EcuBus/pull/161
- [opt]：esbuild 可执行二进制文件处理到操作系统 @sengulhamza 在 https://github.com/ecubus/EcuBus/pull/163

---

## 0.8.45

从 v0.8.44 到 v0.8.45 的变更：

- [opt]：优化测试器逻辑和功能地址
- [api]：移除 RegisterEthVirtualEntity api，通过 UI 中的 simulate_by 配置控制
- [bug]：修复 uds 0x85 参数无法删除
- [bug]：修复 dbc 计算不匹配
- [opt]：启用 backgroundThrottling
- [feat]：添加跟踪覆盖模式 [详情](https://app.whyengineer.com/docs/um/trace/trace.html#overwrite-mode)
- [bug]：修复 can dbc SIG_GROUP_ 无法解析问题
- [bug]：修复 uds negativeResponse 问题
- [bug]：修复 can dbc EV_ 无法解析问题

---

## 0.8.44

从 v0.8.43 到 v0.8.44 的变更：

- [bug]：修复 toomoss can 时钟频率问题
- [feat]：添加暗黑主题 [详情](https://app.whyengineer.com/docs/um/setting/general.html#theme)
- [example]：添加面板示例 [详情](https://app.whyengineer.com/examples/panel/readme.html)
- [feat]：添加面板 LED 组件
- [bug]：修复变量触发器
- [feat]：优化 changeServiceApi
- [example]：添加 uds 0x29 示例 [详情](https://app.whyengineer.com/examples/uds_0x29/readme.html)
- [bug]：修复 worker 响应参数不是缓冲区

---

## 0.8.43

从 v0.8.42 到 v0.8.43 的变更：

- [feat]：添加窗口重新排列功能
- [bug]：修复 toomoss lin 无法停止
- [bug]：修复 dbc 解析全局注释错误
- [api]：添加 linStartScheduler/linStopScheduler api

---

## v0.8.42

从 v0.8.41 到 v0.8.42 的变更：

- [feat]：添加 UDS 代码生成能力
- [bug]：修复 doip tcp 客户端修复端口 TIME_WAIT 状态
- [opt]：优化 HIL 测试
- [opt]：优化多窗口

---

## v0.8.41

从 v0.8.40 到 v0.8.41 的变更：

- [feat]：添加解析 S19 文件 api
- [bug]：修复 doip tcp 日志流错误
- [feat]：多窗口正常

---

## v0.8.40

从 v0.8.39 到 v0.8.40 的变更：

- [example]：添加 doip 网关示例
- [bug]：修复 doip 自身实体日志问题
- [bug]：修复 findService 不匹配包含服务 id 问题

---

## v0.8.39

从 v0.8.38 到 v0.8.39 的变更：

- [feat]：添加 doip 客户端 ip 控制 [详情](https://app.whyengineer.com/docs/um/doip/doip.html#tcp-udp-source-port-control)
- [feat]：vector lin 适配器支持。由 @hmf1235789 在 #153

## **完整变更日志**：https://github.com/ecubus/EcuBus-Pro/compare/v0.8.38...v0.8.39

## v0.8.38

从 v0.8.37 到 v0.8.38 的变更：

- [bug]：修复 uds 服务参数无法保存
- [bug]：修复 tsconfig nodejs 目标版本

---

## v0.8.37

从 v0.8.36 到 v0.8.37 的变更：

- [bug]：修复 LDF 解析带空格 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/145
- [opt]：允许 UDS 服务具有相同子功能，例如：0x31 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/146
- [bug]：ZLG 设备无法关闭 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/144
- [bug]：修复波特率检查和覆盖 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/148
- [feat]：添加 doip 版本选择 @frankie-zeng 在 https://github.com/ecubus/EcuBus-Pro/pull/150
- [bug]：修复 kvaser 多设备
- [feat]：在跟踪中添加 uds 参数解析

## **完整变更日志**：https://github.com/ecubus/EcuBus-Pro/compare/v0.8.36...v0.8.37

## v0.8.36

从 v0.8.35 到 v0.8.36 的变更：

- **[feat]：vector can 完成**
- [feat]：在跟踪中添加设备过滤器
- [bug]：修复 can ia 周期发送数据长度
- [opt]：优化 can 波特率选择
- [feat]：添加 kvaser can 静默模式
- [feat]：添加 kvaser lin 功能

---

## v0.8.35

从 v0.8.34 到 v0.8.35 的变更：

- [功能]: 面板功能
- [功能]:添加 UDS 测试器模拟方式
- [修复]: 修复图表/仪表动态启用
- [修复]:修复 CAN DBC 解析错误

---

## v0.8.34

从 v0.8.33 到 v0.8.34 的变更：

- [修复]:修复 ZLG CAN-FD 设备初始化错误
- [修复]:修复 IPC 获取版本错误，当驱动程序未安装时会失败

---

## v0.8.33

从 v0.8.32 到 v0.8.33 的变更：

- [修复]:修复 ZLG CAN 设备回显
- [功能]:添加 DBC 浮点类型支持

---

## v0.8.32

从 v0.8.31 到 v0.8.32 的变更：

- [修复]:修复 API diagIsPositiveResponse 错误
- [修复]:修复 LIN 诊断从节点响应 ID 错误

---

## v0.8.31

从 v0.8.30 到 v0.8.31 的变更：

- [修复]: 修复频率不是数字类型

---

## v0.8.30

从 v0.8.29 到 v0.8.30 的变更：

- [功能]:添加数据图表功能 [详情](https://app.whyengineer.com/docs/um/graph/graph.html)
- [功能]:添加变量系统功能 [详情](https://app.whyengineer.com/docs/um/var/var.html)
- [功能]:添加一些 ZLG 设备
- [修复]: 修复脚本缓冲区越界
- [修复]:修复同星 CAN 事件丢失
- [功能]:添加同星/ZLG CAN 120Ω 电阻控制

---

## v0.8.29

从 v0.8.28 到 v0.8.29 的变更：

- [功能]:添加 CAN 测试器在线 #102 [详情](https://app.whyengineer.com/docs/um/uds/testerPresent.html)
- [修复]:修复 CANI 中的通道选择 #107

---

## v0.8.28

从 v0.8.27 到 v0.8.28 的变更：

- [修复]:修复 PEAK CAN 波特率错误
- [修复]: 修复布局最大窗口最小容器设置

---

## v0.8.27

从 v0.8.26 到 v0.8.27 的变更：

- [修复]:修复 LDF 注释 #99
- [功能]: 添加包管理

---

## v0.8.26

从 v0.8.25 到 v0.8.26 的变更：

- [功能]:添加构建 \*.node 和 \*.dll 复制
- [修复]:修复 pnpm 未找到
- [优化]: 添加关闭软件时的提示
- [功能]: 添加图表仪表功能
- [功能]:优化 LIN 信号物理值
- [功能]:添加 LIN 编码变更

---

## v0.8.25

从 v0.8.24 到 v0.8.25 的变更：

- [功能]:添加 UI 缩放功能
- [功能]: 重构跟踪完成
- [功能]: 添加脚本结束回调
- [功能]:为 esbuild 添加 node-bindings，但仍需将 .node 复制到 .ScriptBuild
- [修复]:修复同星 LIN 输出电压错误
- [功能]:在跟踪窗口中添加 LIN 校验和类型
- [修复]:修复 LIN ID 错误
- [修复]: 修复保存项目失败
- [修复]:修复 LIN 波特率不是数字
- [修复]:提高 LDF 解析兼容性
- [修复]: 修复关闭项目未清理数据

---

## v0.8.24

从 v0.8.23 到 v0.8.24 的变更：

- [功能]:添加同星 LIN
- [依赖]:更新 axios

---

## v0.8.23

从 v0.8.22 到 v0.8.23 的变更：

- [功能]:UDS 序列与内置脚本
- [功能]:为 UDS 服务添加 FILE 参数
- [修复]:修复 linAddr 中的名称检查

---

## v0.8.22

从 v0.8.21 到 v0.8.22 的变更：

- [功能]:添加 DoIP 直接 TCP 连接 #82

---

## v0.8.21

从 v0.8.20 到 v0.8.21 的变更：

- [修复]:修复 UDP 套接字关闭两次 #80
- [修复]:修复 eth 句柄必需 #81

---

## v0.8.20

从 v0.8.19 到 v0.8.20 的变更：

- [功能]:添加 ZLG ZCAN_USBCANFD_100U 支持
- [修复]: 修复白屏

---

## v0.8.19

从 v0.8.18 到 v0.8.19 的变更：

- [功能]:CLI 测试完成

---

## v0.8.18

从 v0.8.17 到 v0.8.18 的变更：

- [功能]: 测试框架完成
- [功能]: 测试架构基础完成
- [重构]: 重构网络节点逻辑
- [bug]：修复日志序列问题

---

## v0.8.17

从 v0.8.16 到 v0.8.17 的变更：

- [bug]：修复窗口拖拽调整大小错误
- [feat]：添加示例 readme mermaid 支持
- [feat]：添加十六进制解析/写入脚本功能

---

## v0.8.16

从 v0.8.15 到 v0.8.16 的变更：

- [opt]：优化 cani 通道选择

---

## v0.8.15

从 v0.8.14 到 v0.8.15 的变更：

- [feat]：添加 can setSingal
- [feat]：优化 can dbc 解析
- [feat]：添加信号更新
- [feat]：添加解析 dbc 文件

---

## v0.8.14

从 v0.8.13 到 v0.8.14 的变更：

- [opt]：优化 UI 窗口
- [bug]：修复诊断追加，必须具有 transform 属性
- [opt]：优化工具提示时间
- [feat]：从 LIN 数据库生成图形完成
- [feat]：添加 setSignal 脚本 API
- [opt]：优化 LDF 解析兼容性

---

## v0.8.13

从 v0.8.12 到 v0.8.13 的变更：

- [bug]：修复按键事件未关闭
- [feat]：添加 LIN
- [feat]：添加 LIN-TP
- [feat]：添加 UDS over LIN
- [feat]：添加跟踪暂停/播放
- [feat]：添加 LIN IA
- [opt]：添加 LDF 解析空格和错误行显示

---

## v0.8.12

从 v0.8.11 到 v0.8.12 的变更：

- [feat]：添加 LDF 数据库功能

---

## v0.8.11

从 v0.8.10 到 v0.8.11 的变更：

- [feat]：向 CLI 添加 pnpm 功能
- [feat]：添加 ldfParse 代码
- [bug]：修复 can-ia 数据长度!=2 问题

---

## v0.8.10

从 v0.8.9 到 v0.8.10 的变更：

- [bug]：修复枚举导出问题
- [feat]：添加脚本 OnKey 功能
- [feat]：添加 node serialport 库支持

---

## v0.8.9

从 v0.8.8 到 v0.8.9 的变更：

- [bug]：修复 CLI seq 未关闭

---

## v0.8.8

从 v0.8.7 到 v0.8.8 的变更：

- [cli]：初始化首个 CLI 版本，支持 seq 命令
- [feat]：添加 CLI seq 功能
- [opt]：优化 CAN UDS CC 速度
- [bug]：修复 s can 输入问题
- [bug]：修复 eid 无法输入问题

---

## v0.8.7

从 v0.8.6 到 v0.8.7 的变更：

- [example]：添加 doip 和 doip_sim_entity 示例
- [feat]：添加 doip 功能
- [bug]：修复 peak sja1000 支持问题
- [opt]：优化错误格式从十进制到十六进制

---

## v0.8.6

从 v0.8.5 到 v0.8.6 的变更：

- [bug]：修复 sa.node 锁定问题

---

## v0.8.5

从 v0.8.4 到 v0.8.5 的变更：

- [feat]：优化发布说明显示
- [feet]：添加便携式 zip 发布
- [feat]：添加加载 DLL 接口，请参阅 [https://app.whyengineer.com/examples/secure_access_dll/readme.html](https://app.whyengineer.com/examples/secure_access_dll/readme.html)

