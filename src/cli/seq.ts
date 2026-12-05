import { exit } from 'process'
import { ProjectRuntime } from 'src/main/projectRuntime'
import { DataSet } from 'src/preload/data'
import { ensureProjectScriptsBuilt, ensureScriptBuilt } from './build'

export default async function main(
  projectPath: string,
  projectName: string,
  data: DataSet,
  testerName: string,
  seqName?: string,
  cycle = 1
) {
  sysLog.debug(`run sequence ${seqName} for tester ${testerName}`)
  sysLog.debug(
    `valid testers:${Object.values(data.tester)
      .map((t) => t.name)
      .join(',')}`
  )
  const tester = Object.values(data.tester).find((t) => t.name == testerName)
  if (!tester) {
    throw new Error(`tester ${testerName} not found`)
  }
  if (!tester.targetDeviceId) {
    throw new Error(`tester ${testerName} has no target device`)
  }
  const device = data.devices[tester.targetDeviceId]
  if (!device) {
    throw new Error(`tester device not found`)
  }

  let seqIndex = 0
  if (seqName) {
    const foundIndex = tester.seqList.findIndex((s) => s.name == seqName)
    if (foundIndex === -1) {
      throw new Error(`sequence name ${seqName} not found`)
    }
    seqIndex = foundIndex
  }
  if (!tester.seqList[seqIndex]) {
    if (seqName) {
      throw new Error(`sequence ${seqName} not found`)
    }
    throw new Error(`sequence 0 not found`)
  }

  if (tester.script) {
    await ensureScriptBuilt(projectPath, projectName, data, tester.script, { isTest: false })
  }
  await ensureProjectScriptsBuilt(projectPath, projectName, data)

  const runtime = new ProjectRuntime(projectPath, projectName, data)
  await runtime.start({
    applyPanelStartValues: false, // already applied in parseProject
    onDeviceFatalError: () => {
      exit(-1)
    }
  })

  try {
    await runtime.runSequence(tester, device, seqIndex, cycle)
  } finally {
    await runtime.stop()
  }
}
