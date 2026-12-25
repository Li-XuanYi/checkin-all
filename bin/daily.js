#!/usr/bin/env node
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { daily } from '../lib/cloud.js'

async function main() {
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('仅供 Actions 执行')
  const dir = await mkdtemp(join(tmpdir(), 'checkin-run-'))
  try {
    process.umask(0o077)
    Object.assign(process.env, {
      HOME: dir,
      CHECKIN_ALL_HOME: join(dir, 'checkin'),
      MINIMAX_DATA_DIR: join(dir, 'minimax'),
      DSH_CHECKIN_ALL_READONLY: '1',
      DSH_CHECKIN_NO_APP_DISCOVERY: '1',
      TZ: 'Asia/Shanghai',
    })
    const { summary, failed, count } = await daily(process.env)
    console.log(summary)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
    if (!count) console.log('::notice::未配置服务，本次没有签到。请在本机执行 npm run login 和 npm run sync。')
    if (failed) process.exitCode = 1
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// 异常中可能含第三方响应内容，禁止在公共日志打印原始异常。
main().catch(() => {
  console.error('::error::签到任务无法完成，请检查配置并重新运行预检。')
  process.exitCode = 1
})
