# EcuBus-Pro Release Notes

## 0.8.71
Changes since v0.8.70

* **CANopen breaking change** — Worker scripts now use the CANopen v8 API. The compatibility layer for older scripts has been removed. Follow the [migration guide](https://github.com/DaxBot/node-canopen/blob/main/MIGRATION.md) to update affected scripts. ([#505](https://github.com/ecubus/EcuBus-Pro/pull/505), [#508](https://github.com/ecubus/EcuBus-Pro/pull/508))
* **Replay is now offline only** — Replay delivers frames locally without transmitting them on the bus, even in projects saved with online replay enabled. ([#506](https://github.com/ecubus/EcuBus-Pro/pull/506))
* **LIN logs** — Open LIN and mixed CAN/LIN ASC logs in Trace. Replay routes frames by bus and channel and preserves LIN timing and checksums.
* **J1939** — View active (DM1) and previously active (DM2) faults from live traffic or pasted CAN frames. Pasted captures stay separate from live fault history. ([#507](https://github.com/ecubus/EcuBus-Pro/pull/507))
* **XCP** — Display scalar A2L signals from XCP reads and mapped DAQ samples in Data, Graph, Gauge and Panel.
* **CAN** — Schedule periodic frames alongside ISO-TP downloads from the interaction panel or with `startPeriodicCan` in scripts.
* **Network** — Search the tree, pan and zoom the canvas, save layouts and control nodes, loggers and replays from their cards. ([#510](https://github.com/ecubus/EcuBus-Pro/pull/510))
* **Logging** — Fixed frame handling in Vector CAN capture and ASC/BLF replay. Live ASC exports now include buffered frames and the measurement start time. Trace also prevents empty exports and reuse of cleared data. ([#506](https://github.com/ecubus/EcuBus-Pro/pull/506))
* **CAN timing** — Fixed bitrate setup on Kvaser and Vector adapters and added checks for invalid bit timing. ISO-TP now handles flow control frames that arrive before the first transmit confirmation. ([#507](https://github.com/ecubus/EcuBus-Pro/pull/507))
* **LIN** — Fixed enhanced checksum calculation for LinCable slave responses by using the protected identifier.
* **Proxy support** — Sign-in, token refresh and plugin marketplace downloads now use Electron's proxy settings. ([#511](https://github.com/ecubus/EcuBus-Pro/issues/511))
* **Builds** — PostHog analytics can now be configured at build time.

## 0.8.70
Changes since v0.8.69:

* feat(xcp): add Rust N-API A2L parser, viewer, worker API, and example ([#503](https://github.com/ecubus/EcuBus-Pro/pull/503))
* fix(vector): detect LIN and CAN piggybacks via active bus capabilities ([#501](https://github.com/ecubus/EcuBus-Pro/pull/501)) ([#502](https://github.com/ecubus/EcuBus-Pro/pull/502))
* feat(attach): shared-session attach mode — AI joins the running GUI session ([#500](https://github.com/ecubus/EcuBus-Pro/pull/500))
* feat(mcp): add MCP server for AI-driven ECU testing ([#499](https://github.com/ecubus/EcuBus-Pro/pull/499))
* fix build
* feat(cli): enhance build process and logging for project scripts
* fix(build): give planned test nodes a required children array
* fix(cli): share test selection and serial open with the GUI
* feat(xcp): add XCP master, XCPlite coverage, and a connection UI ([#432](https://github.com/ecubus/EcuBus-Pro/pull/432))
* fix(panel): align marquee with drag coordinates ([#496](https://github.com/ecubus/EcuBus-Pro/pull/496))
* feat(can): added the CSS Electronics CANsub device ([#495](https://github.com/ecubus/EcuBus-Pro/pull/495))
* docs(lincable): add Tindie link to international purchase options ([#494](https://github.com/ecubus/EcuBus-Pro/pull/494))
* fix(log): await full async flush of all loggers on globalStop and test stop
* feat(ostrace): enhance OS trace parsing, timeline overview, and timing analysis
* feat(worker): add ASC/BLF log recording API and fix test lifecycle hooks

## 0.8.69
Changes since v0.8.68:

* feat(can): add Renode External Control CAN/CAN-FD client and remove Simulate CAN JSON-RPC server
* feat(app): support running multiple EcuBus-Pro instances concurrently with isolated sessions, OAuth routing, and persisted theme preference
* fix(cli): resolve nodeCan imports in the CLI production build
* feat(network): wire Node Active enable/disable control ([#491](https://github.com/ecubus/EcuBus-Pro/pull/491))
* fix(cantp,uds): ISO 15765-2 reception fixes and ISO 14229-2 P2 (stop at SF/FF) for [#487](https://github.com/ecubus/EcuBus-Pro/pull/487) ([#488](https://github.com/ecubus/EcuBus-Pro/pull/488))

## 0.8.68
Changes since v0.8.67:

* fix(can-ia): keep raw-data edits when sending database frames ([#484](https://github.com/ecubus/EcuBus-Pro/pull/484))
* feat(replay): improve asc and blf logging ([#486](https://github.com/ecubus/EcuBus-Pro/pull/486))
* docs(cdd): point vendored cddtools to its source commit ([#485](https://github.com/ecubus/EcuBus-Pro/pull/485))
* fix(replay): warn when a log channel is missing from the channel map ([#483](https://github.com/ecubus/EcuBus-Pro/pull/483))
* feat(cdd): add read-only fault code table and dtc selection for read dtc requests ([#482](https://github.com/ecubus/EcuBus-Pro/pull/482))
* feat(worker): add an optional progress callback to runUdsSeq ([#478](https://github.com/ecubus/EcuBus-Pro/pull/478))
* fix(test): show each case log without clearing the terminal ([#477](https://github.com/ecubus/EcuBus-Pro/pull/477))
* refactor(panel): store panels in the project file and drop .ecpanel files ([#475](https://github.com/ecubus/EcuBus-Pro/pull/475))
* fix(panel): open binding dialog in editor windows and fix README doc links ([#473](https://github.com/ecubus/EcuBus-Pro/pull/473))
* fix(test): stream console output while a test is still running ([#472](https://github.com/ecubus/EcuBus-Pro/pull/472))
* fix(can-ia): keep clipboard keys working while an interaction window is open ([#471](https://github.com/ecubus/EcuBus-Pro/pull/471))
* fix(panel): keep slider, path and numeric drafts in sync with received values ([#470](https://github.com/ecubus/EcuBus-Pro/pull/470))
* docs(panel): add panel examples to the PANEL catalog and refresh readme screenshots ([#467](https://github.com/ecubus/EcuBus-Pro/pull/467))
* fix(panel): ignore variable writes until measurement has started ([#466](https://github.com/ecubus/EcuBus-Pro/pull/466))
* Group each case in the Test log and highlight it from the tree ([#465](https://github.com/ecubus/EcuBus-Pro/pull/465))
* fix(ipc): enhance error handling in build and global start processes
* Update support.md ([#464](https://github.com/ecubus/EcuBus-Pro/pull/464))
* fix(test): show status and duration for duplicate test names ([#463](https://github.com/ecubus/EcuBus-Pro/pull/463))
* feat(panel): add free-layout panels and remember value option ([#450](https://github.com/ecubus/EcuBus-Pro/pull/450))
* Serve PC MCAL JSON-RPC from Simulate CAN ([#459](https://github.com/ecubus/EcuBus-Pro/pull/459))
* fix(can): pause tester present across physical and functional addresses ([#458](https://github.com/ecubus/EcuBus-Pro/pull/458))
* fix(test): stop Node 24 from skipping every test in test_simple ([#457](https://github.com/ecubus/EcuBus-Pro/pull/457))
* feat(slcan): support WeAct Studio USB2CANFD V2 firmware ([#456](https://github.com/ecubus/EcuBus-Pro/pull/456))
* feat(doip): add optional OEM-specific routing activation field ([#453](https://github.com/ecubus/EcuBus-Pro/pull/453))
* Update support.md

## 0.8.67
Changes since v0.8.66:

* fix(logging): prevent dropped frames in multi-device logs by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/420
* fix(cli): package vsomeip worker so SOME/IP tests can run headless by @muchbt in https://github.com/ecubus/EcuBus-Pro/pull/423
* fix(logging): configure log destination and file names by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/421
* Fix Peak ISO-TP instability during large UDS transfers (#425) by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/426
* docs: add Cursor Cloud specific setup instructions to AGENTS.md by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/429
* fix(logging): ASC 扩展帧 ID 补上末尾 x by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/430
* Add Cloud Agent development environment config by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/431
* feat(cli): JSON-RPC server for PC MCAL-CAN by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/424
* fix(cdd): rebuild CDD import on cddtools, read field values correctly (#422) by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/434
* fix(odx): accept byte fields written with a 0x prefix, and read comparams from the document (#422) by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/437
* New Crowdin Translations by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/433
* feat(ldf): sync node Protocol when General LIN Version changes by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/438
* feat(lini): add select all / deselect all for schedule frame Active column by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/442
* Upgrade Electron to 44 and use built-in window state persistence by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/443
* feat(graph): overlay multiple variables on a single timeline by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/445
* fix(worker): expose linStartScheduler in worker script bundle by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/447

## 0.8.66
Changes since v0.8.65:

 
* [feat]: add `ecb_cli rpc` JSON-RPC 2.0 server for PC MCAL-CAN (C) drivers
* [feat]: GUI JSON-RPC gateway — external `Can.Write` is transmitted as Tx on live devices
* [opt]:opt serial port in network
* Fix device handling and CANLE frame definition consistency by @zhangjiance in https://github.com/ecubus/EcuBus-Pro/pull/383
* Enhance raw data editor with auto-focus, tooltips, and context menu by @zhangjiance in https://github.com/ecubus/EcuBus-Pro/pull/386
* fix(cdd): improve tester interface import by @EclipsedWing in https://github.com/ecubus/EcuBus-Pro/pull/387
* Fix running selected test cases in test config by @EclipsedWing in https://github.com/ecubus/EcuBus-Pro/pull/391
* feat(serial): add serial (UART) hardware device with script & trace integration. by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/399
* Fix Vector LIN initialization failure by @EclipsedWing in https://github.com/ecubus/EcuBus-Pro/pull/401
* Fix LDF parser optional channel name handling by @EclipsedWing in https://github.com/ecubus/EcuBus-Pro/pull/402
* Fix Vector CAN/LIN channel filtering by bus type by @EclipsedWing in https://github.com/ecubus/EcuBus-Pro/pull/404
---



## 0.8.65
Changes since v0.8.64:

 
* [bug]:fix script lin signal trigger 
* [opt]:add uds sequence and service dulp #350 
* [fix]: add missing 'src' path alias for renderer imports (#352) 
* [feat]: macOS support, BLF replay reader, and network topology enhancements (#347) 
* [bug]:fix log change uds service 
* [bug]:fix seqeunce sort #346 
* [bug]:fix module imports in report.js 
* [bug]:Implement variable setting in IPC handler with data update logic #327 
* [bug]:fix panel image can't display local image 
* [opt]:opt panel led, allow custom svg 
* [bug]:fix plugin script path issue
* [feat]:drag-and-drop BLF/ASC parsing with detail panel by @lixiaoxie in https://github.com/ecubus/EcuBus-Pro/pull/354
* [feat]:add CAN-TP worker API and can_tp example by @crazy0104 in https://github.com/ecubus/EcuBus-Pro/pull/376
* [opt]:* Refactor Candle capabilities and enhance timing features by @zhangjiance in https://github.com/ecubus/EcuBus-Pro/pull/379
---


## 0.8.64
Changes since v0.8.63:

 
* [bug]:fix module imports in report.js 
* [bug]:Implement variable setting in IPC handler with data update logic #327 
* [bug]:fix panel image can't display local image 
* [opt]:opt panel led, allow custom svg 
* [bug]:fix plugin script path issue
* [feat]:someip feature done, [Detail](https://app.whyengineer.com/docs/um/someip/)
* [feat]:add cdd parse by @crazy0104 in #328
---


## 0.8.63
Changes since v0.8.62:

 
* [feat]:add canopen api 
* [bug]:fix logger empty log file 
* [opt]:opt script api import
* [bug]:fix uds job not found issue
---

## 0.8.62
Changes since v0.8.61:

* [bug]:fix ldf parse without nodeAttr 
* [example]:add can fuzz example 
* [feat]:add fuzz api ref form can-hax 
* [feat]:add count display in trace window 
* [bug]:fix dbc file others encode 
* [bug]:fix unsigned 32-bit value handling in signal reading. 
* [replay]:attach database info to replay frame 
* [uds]:add odx parse and import feature
---



## 0.8.61
Changes since v0.8.60:
* [base]:integrated python
* [base]:optimized with python-canmatrix as a replacement for the original dbc parser; all CAN databases need to be reimported
* [base]:add agent skills generate 
* [base]:add can replay feature(offline mode), only asc format log file support 
* [cli]:add build code with minify ability 
* [api]:add can message proxy with signals 
* [base]:add lin asc format logger 
* [ui]:add channel number display in hardware setup page 
* [logger]:add lin asc logger
---

## 0.8.60
changes from v0.8.59 to v0.8.60:
 
* [api]:add linBaudRateCtrl api, [detail](https://app.whyengineer.com/scriptApi/functions/linBaudRateCtrl.html)
* [base]:fix plugin setting doesn't exist
* [base]:add multi language support, and zh-CN language has published in [Plugin Marketplace](https://app.whyengineer.com/docs/plugin/)
---



## 0.8.59
Changes from v0.8.58 to v0.8.59:

 
* [plugin]:add custom plugin download path feature 
* [can]:fix period timer doesn't update data 
* [lin]:fix lin diag sch delay issue 
* [plugin]:fix plugin has specal char path 
* [script]:add serial port script api
---

## 0.8.58
Changes from v0.8.57 to v0.8.58:

 
* [feat]:add logger file choose 
* [bug]:fix cli pnpm try to found node 
* [bug]:fix ecb file read use others encoding 
* [feat]:remove panel group component 
* [opt]:add hex and s19 built in uds service 
* [feat]:add setVars api 
* [bug]:fix vector period send failed (#256) 
* [bug]:fix normal node can't access uds service 
* [bug]:fix dbc file physValue calc when it has vt
---

## 0.8.57
Changes from v0.8.56 to v0.8.57:

* [bug]:fix lin can sendout ID 0
* [bug]:fix param save error when witout subfunc 
* [opt]:opt message windows for amazing performance 
* [opt]:refactor ecubus workerpool, all node script need rebuild
* [example]:add can e2e example 
* [opt]:opt cantp id check 
* [bug]:fix script lin can data isn't buffer 
* [bug]:fix sa dll cmake template 
* [bug]:fix can get from database length error 
* [feat]:update license to apache 
* [opt]:logger file name record with timestamp 
* [bug]:fix script can't get correct signal value 
* [feat]:add peak period send can ability 
* [feat]:add vector period send can ability 
* [feat]:add kvaser period send can ability 
* [opt]:use mitt to replace self eventbus 
* [opt]:opt graph bigdata 
* [opt]:opt example image display 
* [opt]:opt graph tooltip and step control 
* [opt]:add uuid to internal data array 
* [bug]:fix sequence status index error 
* [feat]:add mutli trace 
* [feat]:add lin auto addressing examples 
* [opt]:change precise from ms to us in trace window 
* [bug]:fix var doesn't change in script 
* [opt]:allow same sunfucntion with suppress
* [feat]:add plugin ability [Detail](https://app.whyengineer.com/docs/um/plugin/plugin.html)
* [feat]:add OSEK os trace ability [Detail](https://app.whyengineer.com/docs/um/osTrace/)
---


## 0.8.56
Changes from v0.8.55 to v0.8.56:

* [feat]:add auto build script when start 
* [bug]:fix uds TesterPresent can't set 0x80 
* [bug]:fix can dbc value undefined issue 
* [feat]:add can statistics sentCnt and recvCnt 
* [feat]:add high precision timer
---

## 0.8.55
Changes from v0.8.54 to v0.8.55:

* [feat]:add archLinux build in https://github.com/ecubus/EcuBus-Pro/pull/197 by @taotieren
* [bug]:fix api runUdsSeq can run correnct sequence bug 
* [feat]:base someip feature ok, [Detail](https://app.whyengineer.com/zh/docs/um/someip/)
* [api]:add getSignal api 
* [api]:add onSignal API
---


## 0.8.54
Changes from v0.8.53 to v0.8.54:

* [update] add display version info for candle in https://github.com/ecubus/EcuBus-Pro/pull/194 by @RCSN
* [bug]:fix script build doesn't copy *.node
* [bug]:fix the log clearing process, which casue some init log been cleared 
* [demo]:add NSUC1612_LIN_OTA demo 
* [bug]:fix crc error
---

## 0.8.53
Changes from v0.8.52 to v0.8.53:

 
* [api]:add lin power control api 
* [opt]:opt trace performance 
* [opt]:opt trace uds instrance and dir 
* [opt]:remove uds max buffer size limit
* [opt]:add CAN error reporting for Candle device in https://github.com/ecubus/EcuBus-Pro/pull/191 by @RCSN

---

## 0.8.52
Changes from v0.8.51 to v0.8.52:

 
* [feat]:add file logger 
* [bug]:fix esbuild missing in linux 
* [opt]:opt lin tp sch method 
* [opt]:opt ecb_cli test subcommand
---



## 0.8.51
Changes from v0.8.50 to v0.8.51:

 
* [bug]:fix dbc motorola signal data parse
* [opt]:opt linCable error display
* [opt]:opt lin_conformance_test example
* [opt]:init sae j2602 test example
---


## 0.8.50
Changes from v0.8.49 to v0.8.50:

* [opt]: add new line to every file by @NiiMER in #3c673a4
* [feat]:add trace id filter and delta time in overwrite mode 
* [opt]:opt test beforeEach and afterEach and log display 
* [opt]:add 中文文档 
* [feat]:Pwm output by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/176
* [opt]:add socket clear 
* [bug]:fix vector can ts discontinuity 
* [feat]:linCable add PWM output ability 
* [opt]:allow doesn't access vector channel 
* [bug]:fix enter input in service config page
---

## 0.8.49
Changes from v0.8.48 to v0.8.49:

 
* [bug]:fix parseInt return negative value 
* [bug]:fix panel view data change flow 
* [opt]:allow funcional address return 
* [opt]:opt ldf parse 
* [bug]:fix lin ldf logical value display error 
* [feat]:add gs_usb(candle) support
---

## 0.8.48
Changes from v0.8.47 to v0.8.48:

 
* [opt]:opt message align to left 
* [bug]:fix mem leak 
* [feat]:add SecureAccessGenerateKeyEx and SecureAccessGenerateKeyExOpt buildin script 
* [bug]:fix ldf/dbc parse issue 
* [opt]:opt test node in network 
* [opt]:opt lin ldf parse
---

## 0.8.47
Changes from v0.8.46 to v0.8.47:

### Highlighted

**[EcuBus LinCable](https://app.whyengineer.com/docs/um/hardware/lincable.html)** – USB to LIN Adapter for Automotive Development **Launched**!

Features:

* Fault Injection and Conformance Testing
* Advanced LIN Protocol Support
* Cross-Platform and Software Integration
* Open Communication Protocol for Secondary Development
* DFU Firmware Update Support

### Other Changes
 
* [bug]:fix vector lin master can't receive by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/169
* [feat]:run single test case ok 
* [bug]:fix get vendor failed 
* [opt]:opt diff platform vendor 
* [opt]:opt slcan timestamp and canfd 
---


## 0.8.46
Changes from v0.8.45 to v0.8.46:

* [bug]:fix fc send multi times issue
* [feat]:add slcan can can-fd @frankie-zeng in https://github.com/ecubus/EcuBus/pull/165
* [bug]:fix dbc parse signal name has int str 
* [bug]:fix test log overlap 
* [bug]:fix nodeitem flow control by isTest 
* [opt]:make secureAccess work in windows only @frankie-zeng in https://github.com/ecubus/EcuBus/pull/161
* [opt]:esbuild executable bin handling to OS by @sengulhamza in https://github.com/ecubus/EcuBus/pull/163
---



## 0.8.45
Changes from v0.8.44 to v0.8.45:

 
* [opt]:opt tester logical&func address 
* [api]:remove RegisterEthVirtualEntity api, control by simulate_by config in UI 
* [bug]:fix uds 0x85 param can't be delete 
* [bug]:fix dbc calc unmatch 
* [opt]:enable backgroundThrottling 
* [feat]:add trace overwrite mode [Detail](https://app.whyengineer.com/docs/um/trace/trace.html#overwrite-mode)
* [bug]:fix can dbc SIG_GROUP_ can't parse issue 
* [bug]:fix uds negativeResponse issue 
* [bug]:fix can dbc EV_ can't parse issue
---



## 0.8.44
Changes from v0.8.43 to v0.8.44:

 
* [bug]:fix toomoss can clock freq issue 
* [feat]:add dark theme [Detail](https://app.whyengineer.com/docs/um/setting/general.html#theme)
* [example]:add panel example [Detail](https://app.whyengineer.com/examples/panel/readme.html)
* [feat]:add panel led component 
* [bug]:fix var trigger 
* [feat]:opt changeServiceApi 
* [example]:add uds 0x29 example [Detail](https://app.whyengineer.com/examples/uds_0x29/readme.html)
* [bug]:fix worker resp param is not buffer
---



## 0.8.43
Changes from v0.8.42 to v0.8.43:

 
* [feat]:add windows rearrange feature 
* [bug]:fix toomoss lin can't stop 
* [bug]:fix dbc parse global comment error 
* [api]: add linStartScheduler/linStopScheduler api
---



## v0.8.42
Changes from v0.8.41 to v0.8.42:


* [feat]:add UDS code generate ability 
* [bug]:fix doip tcp client fix port TIME_WAIT state 
* [opt]:opt HIL test 
* [opt]:opt multi-windows
---



## v0.8.41
Changes from v0.8.40 to v0.8.41:

 
* [feat]:add parse S19 file api 
* [bug]:fix doip tcp log stream error 
* [feat]:multi windows ok
---



## v0.8.40
Changes from v0.8.39 to v0.8.40:

* [example]:add doip gateway example 
* [bug]:fix doip self entiry log issue 
* [bug]:fix findService unmatch contains service id issue 
---


## v0.8.39
Changes from v0.8.38 to v0.8.39:

 
* [feat]:add doip client ip control [Detail](https://app.whyengineer.com/docs/um/doip/doip.html#tcp-udp-source-port-control)
* [feat]:vector lin adapter support. by @hmf1235789 in #153


**Full Changelog**: https://github.com/ecubus/EcuBus-Pro/compare/v0.8.38...v0.8.39
---



## v0.8.38
Changes from v0.8.37 to v0.8.38:

 
* [bug]:fix uds service param can't save
* [bug]:fix tsconfig nodejs target version
---




## v0.8.37
Changes from v0.8.36 to v0.8.37:

* [bug]:fix LDF parse with space by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/145
* [opt]:allow UDS service with same sub-function, ex: 0x31 by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/146
* [bug]:ZLG device can't close by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/144
* [bug]:fix the baudrate check and overwrite by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/148
* [feat]:add doip version choose by @frankie-zeng in https://github.com/ecubus/EcuBus-Pro/pull/150
* [bug]:fix kvaser multi device
* [feat]:add uds param parse in trace 


**Full Changelog**: https://github.com/ecubus/EcuBus-Pro/compare/v0.8.36...v0.8.37
---



## v0.8.36
Changes from v0.8.35 to v0.8.36:

 
* **[feat]:vector can done**
* [feat]:add device filter in trace 
* [bug]:fix can ia period send data length 
* [opt]:opt can baudrate choose 
* [feat]:add kvaser can silent mode 
* [feat]:add kvaser lin feature
---



## v0.8.35
Changes from v0.8.34 to v0.8.35:

* [feat]:panel feature 
* [feat]:add uds tester simulate by 
* [bug]:fix graph/gauge dynamic enable 
* [bug]:fix can dbc parse error 
---



## v0.8.34
Changes from v0.8.33 to v0.8.34:

 
* [bug]:fix zlg can-fd device init error 
* [bug]:fix ipc get version bug, it will failed when driver not installed
---



## v0.8.33
Changes from v0.8.32 to v0.8.33:

* [bug]:fix zlg can device echo
* [feat]:add dbc float type support
---



## v0.8.32
Changes from v0.8.31 to v0.8.32:

 
* [bug]:fix api diagIsPositiveResponse error 
* [bug]:fix lin diag slave resp ID error
---



## v0.8.31
Changes from v0.8.30 to v0.8.31:

 
* [bug]:fix freq isn't number type
---



## v0.8.30
Changes from v0.8.29 to v0.8.30:
 
* [feat]:add data graph ok [Detail](https://app.whyengineer.com/docs/um/graph/graph.html)
* [feat]:add var system ok [Detail](https://app.whyengineer.com/docs/um/var/var.html)
* [feat]:add some ZLG device 
* [bug]:fix script buffer outbound 
* [bug]:fix toomoss can event miss 
* [feat]:add toomoss/zlg can 120res control
---



## v0.8.29
Changes from v0.8.28 to v0.8.29:

 
* [feat]:add can tester present #102 [Detail](https://app.whyengineer.com/docs/um/uds/testerPresent.html)
* [bug]:fix channel choose in cani #107 
---

## v0.8.28
Changes from v0.8.27 to v0.8.28:

 
* [bug]:fix PEAK can baudrate bug 
* [bug]:fix layout max windows min containment setup
---

## v0.8.27
Changes from v0.8.26 to v0.8.27:

 
* [bug]:fix ldf comment #99 
* [feat]:add package manage
---

## v0.8.26
Changes from v0.8.25 to v0.8.26:

 
* [feat]:add build *.node and *.dll copy 
* [bug]:fix pnpm not found 
* [opt]:add tip when close software 
* [feat]:add graph gauge feature 
* [feat]:opt lin signal physical value 
* [feat]:add lin encode change
---

## v0.8.25
Changes from v0.8.24 to v0.8.25:

 
* [feat]:add UI zoom feature 
* [feat]:refactor trace done 
* [feat]:add script end callback 
* [feat]:add node-bindings for esbuild, but still need copy .node to .ScriptBuild 
* [bug]:fix toomoss lin output voltage error 
* [feat]:add lin checksum type in trace windows 
* [bug]:fix lin id error 
* [bug]:fix save project failed 
* [bug]:fix lin baudrate isn't number 
* [bug]:Increase ldf parsing compatibility 
* [bug]:fix close project doesn't clean data
---

## v0.8.24
Changes from v0.8.23 to v0.8.24:

 
* [feat]:add toomoss lin 
* [dep]:update axios
---

## v0.8.23
Changes from v0.8.22 to v0.8.23:

 
* [feat]:uds sequence with build in script 
* [feat]:add FILE param to uds service 
* [bug]:fix name check in linAddr
---

## v0.8.22
Changes from v0.8.21 to v0.8.22:

 
* [feat]:add doip connect tcp directly #82
---

## v0.8.21
Changes from v0.8.20 to v0.8.21:

 
* [bug]:fix udp socket close twice #80 
* [bug]:fix eth handle is required #81
---

## v0.8.20
Changes from v0.8.19 to v0.8.20:

 
* [feat]:add ZLG ZCAN_USBCANFD_100U support 
* [bug]:fix white screen
---

## v0.8.19
Changes from v0.8.18 to v0.8.19:

 
* [feat]:cli test ok
---

## v0.8.18
Changes from v0.8.17 to v0.8.18:

 
* [feat]:test framework ok 
* [feat]:test arch base ok 
* [refactor]: Refactor network node logic 
* [bug]:fix log sequence issue
---

## v0.8.17
Changes from v0.8.16 to v0.8.17:

 
* [bug]:fix windows drag resize bug 
* [feat]:add example readme mermaid support 
* [feat]:add hex parse/write script ability
---

## v0.8.16
Changes from v0.8.15 to v0.8.16:

 
* [opt]:opt cani channel choose
---

## v0.8.15
Changes from v0.8.14 to v0.8.15:

 
* [feat]:add can setSingal 
* [feat]:opt can dbc parse 
* [feat]:add signal update 
* [feat]:add prase dbc file
---

## v0.8.14
Changes from v0.8.13 to v0.8.14:

 
* [opt]:opt ui window 
* [bug]:fix diag append, must has transform attribute 
* [opt]:opt tooltip time 
* [feat]:gragh from lin database ok 
* [feat]:add setSignal script api 
* [opt]:opt ldf parse compatibility
---

## v0.8.13
Changes from v0.8.12 to v0.8.13:

 
* [bug]:fix key event not off 
* [feat]:add lin 
* [feat]:add lin-tp 
* [feat]:add uds over lin 
* [feat]:add trace pause/play 
* [feat]:add lin ia 
* [opt]:add ldf parse space and error lines display
---

## v0.8.12
Changes from v0.8.11 to v0.8.12:

 
* [feat]:add LDF database feature
---

## v0.8.11
Changes from v0.8.10 to v0.8.11:

 
* [feat]:add pnpm ability to cli 
* [feat]:add ldfParse code 
* [bug]:fix can-ia data length!=2 issue
---

## v0.8.10
Changes from v0.8.9 to v0.8.10:

 
* [bug]:fix enum export issue 
* [feat]:add script OnKey feature 
* [feat]:add node serialport lib support
---

## v0.8.9
Changes from v0.8.8 to v0.8.9:

 
* [bug]:fix cli seq doesn't close
---

## v0.8.8
Changes from v0.8.7 to v0.8.8:

 
* [cli]:init first cli version, support seq command 
* [feat]:add cli seq ability 
* [opt]:opt can uds cc speed 
* [bug]:fix s can input issue 
* [bug]:fix eid can't input issue
---

## v0.8.7
Changes from v0.8.6 to v0.8.7:

 
* [example]: add doip and doip_sim_entity examples 
* [feat]:add doip feature 
* [bug]:fix peak sja1000 support issue 
* [opt]:opt error form dec to hex
---

## v0.8.6
Changes from v0.8.5 to v0.8.6:

 
* [bug]:fix sa.node lock issue
---

## v0.8.5
Changes from v0.8.4 to v0.8.5:

 
* [feat]:opt release note display 
* [feet]: add portable zip release 
* [feat]: add load dll interface, see [https://app.whyengineer.com/examples/secure_access_dll/readme.html](https://app.whyengineer.com/examples/secure_access_dll/readme.html)

