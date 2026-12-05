import path from 'path'
import fsP from 'fs/promises'
import fs from 'fs'
import { DataSet } from 'src/preload/data'
import { prepareProjectVars } from '../main/projectRuntime'

export async function parseProject(projectPath: string): Promise<{
  data: DataSet
  projectPath: string
  projectName: string
}> {
  if (!path.isAbsolute(projectPath)) {
    projectPath = path.join(process.cwd(), projectPath)
  }
  if (!fs.existsSync(projectPath)) {
    throw new Error(`project file ${projectPath} not found`)
  }

  try {
    const content = await fsP.readFile(projectPath, 'utf-8')
    const data1 = JSON.parse(content)
    const info = path.parse(projectPath)
    const data = prepareProjectVars(data1.data as DataSet, { applyPanelStartValues: true })

    return {
      data,
      projectPath: info.dir,
      projectName: info.base
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('project file')) {
      throw e
    }
    throw new Error(`project file ${projectPath} is not a valid file`)
  }
}
