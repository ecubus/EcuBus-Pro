/* eslint-disable no-var */
import { Command, program } from 'commander'
import { version } from '../../package.json'
import seqMain from './seq'
import path from 'path'
import fs from 'fs'
import { Logger, transports } from 'winston'
import { exit } from 'process'
import { format } from 'winston'
import { createLogs } from 'src/main/log'
import Transport from 'winston-transport'
import colors from 'colors'
import { CanMessage } from 'src/main/share/can'
import { ServiceItem } from 'src/main/share/uds'
import { LinMsg } from 'src/main/share/lin'
import { SerialMessage } from 'src/main/share/serial'
import vm from 'vm'
import pnpmScript from '../../resources/bin/pnpm/pnpm.cjs?asset&asarUnpack'
import { glob } from 'glob'
import testMain from './test'
import { TestEvent } from 'node:test/reporters'
import dllLib from '../../resources/lib/zlgcan.dll?asset&asarUnpack'
import { build as buildFunc } from './build'
import { parseProject } from './project'
import { pluginMain } from './plugin'
import 'src/renderer/src/helper'

// import async_hooks from 'async_hooks';

// const stacks = new Map();

// const hook = async_hooks.createHook({
//   init(asyncId, type, triggerAsyncId) {
//     if (type === 'PROMISE') {
//       stacks.set(asyncId, new Error().stack);
//     }
//   },
//   destroy(asyncId) {
//     stacks.delete(asyncId);
//   }
// });

// hook.enable();

// // 定时打印还活着的 Promise 创建位置
// setInterval(() => {
//   if (stacks.size > 0) {
//     console.log('Pending Promises:');
//     for (const [id, stack] of stacks) {
//       console.log(`Promise ID=${id} 创建堆栈:\n${stack}`);
//     }
//   }
// }, 2000);

// 创建一个自定义的 Transport 来过滤掉不需要的日志
class FilteredConsoleTransport extends Transport {
  constructor(options: any) {
    super(options)
  }

  log(info: any, callback: () => void) {
    const m = info[Symbol.for('message')]
    if (m) {
      console.log(m)
    }

    // 对于其他日志，正常处理
    callback()
  }
}

const myFormat = format.printf(({ level, message, label, timestamp }) => {
  const map: Record<string, any> = {
    info: colors.blue,
    warn: colors.yellow,
    error: colors.red,
    debug: colors.gray
  }
  let msg = message as any
  let fn = map[level] || colors.white
  let resolvedLabel = label

  if (typeof msg === 'object') {
    if (msg.method == 'canBase') {
      const data = msg.data as CanMessage
      //hex string  with space two by two
      const hexData = data.data.toString('hex').match(/.{2}/g)?.join(' ')
      const msgTypeStr = [
        data.msgType.canfd ? 'CAN-FD' : 'CAN',
        data.msgType.brs ? 'BRS' : '',
        data.msgType.remote ? 'REMOTE' : ''
      ]
        .filter(Boolean)
        .join(' ')
      // 将 ID 转换为十六进制
      const hexId = data.id.toString(16)
      msg = ` ${data.device} | ${data.dir} |ID: 0x${hexId} | TS: ${data.ts} | ${msgTypeStr} | ${hexData}`
    } else if (msg.method == 'udsSent' || msg.method == 'udsRecv') {
      const data = msg.data as { service: ServiceItem; ts: number; recvData?: Buffer; msg?: string }
      const hexData = data.recvData?.toString('hex').match(/.{2}/g)?.join(' ')
      msg = `${data.service.name} | ${msg.method == 'udsSent' ? 'Req' : 'Resp'} |TS: ${data.ts} | ${hexData}`
    } else if (
      msg.method == 'xcpSent' ||
      msg.method == 'xcpRecv' ||
      msg.method == 'xcpErr' ||
      msg.method == 'xcpEvent' ||
      msg.method == 'xcpDaq'
    ) {
      const data = msg.data as {
        name?: string
        symbol?: string
        ts?: number
        bytes?: number[]
        detail?: string
        dir?: 'out' | 'in'
      }
      if (msg.method == 'xcpErr') {
        fn = colors.red
      } else if (msg.method == 'xcpEvent') {
        fn = colors.yellow
      }
      const hexData = Array.isArray(data.bytes)
        ? data.bytes.map((b) => (b & 0xff).toString(16).padStart(2, '0')).join(' ')
        : ''
      const dir = data.dir == 'out' ? 'TX' : 'RX'
      const parts = [data.name || data.symbol || 'XCP', dir, `TS: ${data.ts ?? 0}`]
      if (data.detail) parts.push(data.detail)
      if (hexData) parts.push(hexData)
      msg = parts.join(' | ')
    } else if (msg.method == 'udsIndex') {
      const data = msg.data as {
        index: number
        serviceName: string
        action: 'start' | 'finished' | 'progress'
        percent?: number
      }
      if (data.percent != undefined) {
        msg = `${data.serviceName}#${data.index} | ${data.action} | ${data.percent.toFixed(2)}%`
      } else {
        msg = `${data.serviceName}#${data.index} | ${data.action}`
      }
    } else if (msg.method == 'serialBase') {
      const data = msg.data as SerialMessage
      const raw = data.data as unknown
      const bytes = Buffer.isBuffer(raw)
        ? raw
        : raw instanceof Uint8Array
          ? Buffer.from(raw)
          : Array.isArray(raw)
            ? Buffer.from(raw)
            : Buffer.alloc(0)
      const hexData = bytes.toString('hex').match(/.{2}/g)?.join(' ')
      msg = ` ${data.name} | ${data.dir} | TS: ${data.ts} | ${hexData ?? ''}`
    } else if (msg.method == 'serialError') {
      fn = colors.red
      const data = msg.data as { ts?: number; msg?: string }
      msg = `Serial Error | TS: ${data.ts ?? 0} | ${data.msg || 'error'}`
    } else if (msg.method == 'linBase') {
      const data = msg.data as LinMsg
      //hex string  with space two by two
      const hexData = data.data.toString('hex').match(/.{2}/g)?.join(' ')
      const msgTypeStr = [
        'LIN',
        data.checksumType === 'CLASSIC' ? 'CLASSIC' : 'ENHANCED',
        data.direction === 'SEND' ? 'SEND' : 'RECV'
      ]
        .filter(Boolean)
        .join(' ')
      // 将 ID 转换为十六进制
      const hexId = data.frameId.toString(16)
      msg = ` ${data.name || 'LIN'} | ${data.direction} |ID: 0x${hexId} | TS: ${data.ts} | ${msgTypeStr} | ${hexData}`
    } else if (msg.method == 'linError') {
      const data = msg.data as { msg: string; ts: number; data?: LinMsg }
      if (data.data) {
        const hexId = data.data.frameId.toString(16)
        msg = `LIN Error | ID: 0x${hexId} | TS: ${data.ts} | ${data.msg}`
      } else {
        msg = `LIN Error | TS: ${data.ts} | ${data.msg}`
      }
    } else if (msg.method == 'linEvent') {
      const data = msg.data as { msg: string; ts: number }
      msg = `LIN Event | TS: ${data.ts} | ${data.msg}`
    } else if (msg.method == 'canError' || msg.method == 'udsError') {
      fn = colors.red
      const data = msg.data as { ts: number; msg?: string }
      msg = `${data.msg || 'error'}`
    } else if (msg.method == 'testInfo') {
      const testEvent = msg.data as TestEvent
      if ((testEvent.data as any).name == '____ecubus_pro_test___') {
        // 使用特殊标记来跳过这条日志
        return null
      }
      if (testEvent.type == 'test:dequeue') {
        msg = `START  Test ${testEvent.data.name} starting`
      } else if (testEvent.type == 'test:pass') {
        if (testEvent.data.skip) {
          fn = colors.yellow
          msg = `SKIP   Test ${testEvent.data.name} skipped, ${testEvent.data.details.duration_ms}ms`
        } else {
          fn = colors.green
          msg = `PASS   Test ${testEvent.data.name} passed, ${testEvent.data.details.duration_ms}ms`
        }
      } else if (testEvent.type == 'test:fail') {
        fn = colors.red
        let file = testEvent.data.file
        if (file) {
          file = path.relative(process.cwd(), file)
        }
        msg = `FAIL   Test ${testEvent.data.name} failed, ${testEvent.data.details.duration_ms}ms, file: ${file}:${testEvent.data.line}, details: ${testEvent.data.details.error.message}`
      } else if (testEvent.type == 'test:stdout') {
        const printed = String((testEvent.data as { message?: string }).message ?? '').trim()
        if (!printed) return null
        msg = printed
      } else if (testEvent.type == 'test:diagnostic') {
        msg = testEvent.data.message
        fn = colors.yellow
      } else {
        // 使用特殊标记来跳过这条日志
        return null
      }
    } else if (msg.method == 'setVar') {
      const items = Array.isArray(msg.data)
        ? (msg.data as Array<{ name?: string; value?: unknown }>)
        : []
      const userItems = items.filter(
        (item) =>
          item.name &&
          !item.name.startsWith('Statistics.') &&
          !item.name.startsWith('EventLoopDelay.')
      )
      if (userItems.length === 0) {
        return null
      }
      resolvedLabel = resolvedLabel || 'Var'
      const formatted = userItems
        .map((item) => `${item.name}=${JSON.stringify(item.value)}`)
        .join(', ')
      msg = `TS: ${msg.ts ?? 0} | ${formatted}`
    } else if (msg.method == 'setOption') {
      const data = msg.data as { cmd?: string; val?: any }
      const target =
        data?.val && typeof data.val === 'object' && typeof data.val.name === 'string'
          ? ` | ${data.val.name}`
          : ''
      msg = `Option | ${data?.cmd || ''}${target}`
    } else if (msg.method == 'ipBase') {
      const data = msg.data as {
        dir?: string
        type?: string
        local?: string
        remote?: string
        name?: string
        ts?: number
        data?: Buffer
      }
      const hexData = Buffer.isBuffer(data.data)
        ? data.data.toString('hex').match(/.{2}/g)?.join(' ')
        : ''
      msg = ` ${data.name || 'DoIP'} | ${data.dir} | ${data.type?.toUpperCase() || ''} | ${data.local} -> ${data.remote} | TS: ${data.ts ?? 0} | ${hexData ?? ''}`
    } else if (msg.method == 'ipError') {
      fn = colors.red
      const data = msg.data as { ts?: number; msg?: string }
      msg = `DoIP Error | TS: ${data.ts ?? 0} | ${data.msg || 'error'}`
    } else if (msg.method == 'someipError') {
      fn = colors.red
      const data = msg.data as { ts?: number; error?: string }
      msg = `SOME/IP Error | TS: ${data.ts ?? 0} | ${data.error || 'error'}`
    } else if (msg.method && msg.method.endsWith('udsSystem')) {
      const data = msg.data as { ts: number; msg?: string }
      msg = `${data.msg || 'error'}`
    } else if (msg.method && msg.method.endsWith('udsError')) {
      const data = msg.data as { ts: number; msg?: string }
      msg = `${data.msg || 'error'}`
      fn = colors.red
    } else if (msg.method && msg.method.endsWith('udsScript')) {
      const data = msg.data as { ts: number; msg?: string }
      msg = `${data.msg || 'error'}`
    } else {
      // 对于其他对象，使用 JSON.stringify
      msg = JSON.stringify(msg, null, 2)
    }
  } else if (typeof msg === 'string') {
    msg = msg.trim()
    // msg=''
  }
  return fn(`[${timestamp}][${resolvedLabel ?? 'System'}]:${msg}`)
})

function addLoggingOption(command: Command) {
  command.option(
    '-l,--log-level <level>',
    'print log messages of given level and above only, error->warning->info->debug ',
    'info'
  )
  // .option('--log-file <file>', 'print log messages to file')
}

function createLog(level: string, file?: string) {
  const t: (() => Transport)[] = []
  const f = []
  // const cliFormat = format.cli();
  const timestamp = format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' })

  // 使用自定义的过滤 transport 替代标准控制台 transport
  t.push(() => new FilteredConsoleTransport({ level }))

  f.push(timestamp)
  f.push(myFormat)

  createLogs(t, f)
}

program.version(version).description('EcuBus-Pro command line tool')

// createCliLogs
const seq = program.command('seq').description('run uds sequence')
seq.argument('<project>', 'EcuBus-Pro project path')
seq.argument('<testerName>', 'tester name')
seq.option('-sn, --seqName <seqName>', 'spacial sequence name, empty run first sequence')
seq.option('-c, --cycle <number>', 'cycle number', '1')
addLoggingOption(seq)

seq.action(async (project, testerName, options) => {
  createLog(options.logLevel, options.logFile)
  try {
    const { data, projectPath, projectName } = await parseProject(project)
    await seqMain(projectPath, projectName, data, testerName, options.seqName, options.cycle)
  } catch (e: any) {
    sysLog.error(e.message || 'failed to run sequence')
    exit(1)
  }
})

const test = program.command('test').description('run test config')
test.argument('<project>', 'EcuBus-Pro project path')
test.argument('<name>', 'test config name')
test.option('-r, --report <report>', 'report file name')
test.option('-b, --build', 'force build')
test.option('-t, --testNamePattern <pattern>', 'test name pattern')
test.option('-v, --view', 'just show test tree')
addLoggingOption(test)
test.action(async (project, name, options) => {
  createLog(options.logLevel, options.logFile)
  try {
    const { data, projectPath, projectName } = await parseProject(project)

    await testMain(
      projectPath,
      projectName,
      data,
      name,
      options.report,
      options.build,
      options.view,
      options.testNamePattern
    )
  } catch (e: any) {
    sysLog.error(e.message || 'failed to run test config')
    exit(1)
  }
  //打印还有哪些pending的promise
})

const build = program.command('build').description('build script file')
build.argument('<project>', 'EcuBus-Pro project path')
build.argument('<file>', 'scriptfile')
build.option('-m, --minify', 'minify and obfuscate the output code')
build.option('-o, --output <dir>', 'output directory (default: .ScriptBuild)')

addLoggingOption(build)
build.action(async (project, file, options) => {
  createLog(options.logLevel, options.logFile)
  try {
    const { data, projectPath, projectName } = await parseProject(project)
    // Resolve file path: if not absolute, try relative to project path first, then cwd
    if (!path.isAbsolute(file)) {
      const projectRelativePath = path.join(projectPath, file)
      const cwdRelativePath = path.join(process.cwd(), file)
      if (fs.existsSync(projectRelativePath)) {
        file = projectRelativePath
      } else if (fs.existsSync(cwdRelativePath)) {
        file = cwdRelativePath
      } else {
        // Default to project relative path for error message
        file = projectRelativePath
      }
    }

    await buildFunc(projectPath, projectName, data, file, {
      isTest: options.test,
      obfuscate: options.minify,
      outputDir: options.output
    })
  } catch (e: any) {
    sysLog.error(e.message || 'failed to build script')
    exit(1)
  }
})

//plugin command
const plugin = program.command('plugin').description('manage plugins')
plugin.argument('<plugin-dir>', 'Path to the plugin directory containing manifest.json')
plugin.option(
  '--accessKey <key>',
  'Access key for authentication or get from environment variable ECUBUS_ACCESS_KEY'
)
plugin.option(
  '--accessSecret <secret>',
  'Access secret for authentication or get from environment variable ECUBUS_ACCESS_SECRET'
)
addLoggingOption(plugin)
plugin.action(async (pluginDir, options) => {
  createLog(options.logLevel, options.logFile)
  try {
    await pluginMain(pluginDir, options)
  } catch (e: any) {
    sysLog.error(e.message || 'failed to upload plugin')
    exit(1)
  }
})

const npm = program
  .command('pnpm')
  .description(
    'run pnpm command, see "https://pnpm.io/" or ecb_cli pnpm --help for more information'
  )
npm.argument('<command>', 'pnpm command')
// npm.option('-i, --install <package>', 'Prints the location of the globally installed executables.')
// npm.action(async (command)=>{
//     console.log('run npm command',command)

// })
if (process.argv[1] == 'pnpm' || process.argv[2] == 'pnpm') {
  const index = process.argv.findIndex((v) => v == 'pnpm')
  if (process.argv[index + 1] == 'init') {
    if (fs.existsSync('package.json')) {
      console.log('package.json already exists')
      exit(0)
    }
    //create package.json
    //read *.ecb in current folder
    const files = glob.globSync('*.ecb')
    let name = 'EcuBus-Pro'
    if (files.length > 0) {
      name = path.parse(files[0]).name
    }
    const packageJson = {
      name,
      version: '1.0.0',
      description: 'EcuBus-Pro project',
      scripts: {
        test: 'echo "Error: no test specified" && exit 1'
      },
      keywords: ['EcuBus-Pro']
    }
    fs.writeFileSync('package.json', JSON.stringify(packageJson, null, 2))
    console.log(`created package.json to ${path.join(process.cwd(), 'package.json')}`)
    exit(0)
  }
  //修改process.argv
  process.argv = ['ecubus-pro', 'pnpm', ...process.argv.slice(index + 1)]
  const [major, minor] = process.version.slice(1).split('.')
  const vmModule = { exports: {} }
  process.env.XDG_CONFIG_HOME = path.join(process.cwd(), '.config')
  const context = vm.createContext({
    exports: vmModule.exports,
    module: vmModule,
    process: process,
    require: require,
    global: global,
    Buffer: Buffer,
    major: major,
    minor: minor,
    pnpm__startedAt: Date.now(),
    URLSearchParams: URLSearchParams,
    console: console,
    __dirname: path.dirname(pnpmScript),
    __filename: __filename,
    URL: URL,
    setInterval: setInterval,
    clearInterval: clearInterval,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setImmediate: setImmediate,
    clearImmediate: clearImmediate
  })
  const content = fs.readFileSync(pnpmScript, 'utf-8')
  const script = new vm.Script(content)
  script.runInContext(context)
} else {
  program.parse()
}
// console.log(process.argv)
