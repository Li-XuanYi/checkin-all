#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { listAccounts, loadSecrets, updateSecrets } from '../lib/checkin-secrets.js'
import { startDeviceLogin, refreshCredential } from '../lib/credentials.js'
import { refreshOfficeAce } from '../lib/providers/officeace.js'
import { Runner } from '../lib/runner.js'
import { encode, expired, manual, manualEntry, project, secretName, services } from '../lib/cloud.js'

const base = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share')
const home = join(base, 'checkin-all-actions')
const env = { CHECKIN_ALL_HOME: home }
let terminal
let muted = false

async function ask(prompt, hidden = false) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互终端运行')
  if (!terminal) {
    const output = new Writable({
      write(chunk, encoding, done) {
        if (muted) done()
        else process.stdout.write(chunk, done)
      },
    })
    terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
    terminal.on('SIGINT', () => { terminal.close(); process.exit(130) })
  }
  muted = hidden
  try {
    if (hidden) process.stdout.write(prompt)
    return (await terminal.question(hidden ? '' : prompt)).trim()
  } finally {
    muted = false
    if (hidden) process.stdout.write('\n')
  }
}

async function authorize(id) {
  let region = 'cn'
  if (['qoder', 'buddy', 'minimax'].includes(id)) {
    if ((await ask('国内版按回车，国际版输入 i > ')).toLowerCase() === 'i') {
      region = id === 'minimax' ? 'en' : 'intl'
    }
  }
  if (manual.has(id)) {
    const raw = await ask(`${manual.get(id)}（输入隐藏，回车确认）> `, true)
    return manualEntry(id, raw, region)
  }
  if (id === 'minimax') {
    const device = await startDeviceLogin({ buildEnv: 'prod', region })
    console.log('请打开', device.verificationUriComplete || device.verificationUri)
    console.log('设备码', device.userCode)
    return { ...await device.poll({}), region }
  }
  // 每次授权使用全新的空目录，避免读取或上传桌面客户端已有的登录态。
  const dir = await mkdtemp(join(home, 'login-'))
  const loginEnv = { ...process.env, CHECKIN_ALL_HOME: dir, DSH_CHECKIN_NO_APP_DISCOVERY: '1' }
  const runner = new Runner({ env: loginEnv })
  try {
    const info = await runner.loginStart(id, { region })
    if (info.mode === 'browser-window') console.log('请在弹出的独立窗口中完成登录。')
    else console.log('请在浏览器中完成授权。若没有自动打开，请访问', info.verificationUri)
    const result = await runner.loginWait(id, { region, timeoutMs: info.expiresInSec * 1000 })
    if (!result.ok) throw new Error('授权未完成')
    const entries = await listAccounts(id, loginEnv)
    if (entries.length !== 1) throw new Error('未找到唯一的授权记录')
    return entries[0]
  } finally {
    runner.cancelLogin(id)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn('请关闭本次登录窗口并清理临时目录', dir)
    })
  }
}

async function login(ids, explicit, saved) {
  await mkdir(home, { recursive: true, mode: 0o700 })
  console.log('配置本机专用副本，每个服务一个账号。尚未上传到 GitHub。')
  console.log('已有配置可用 npm run login -- 服务ID 单独更新。')
  for (const id of ids) {
    if (!explicit && saved[id] && !expired(saved[id])) {
      console.log(`${services.get(id)} 已保存，跳过`)
      continue
    }
    const label = saved[id] ? '重新授权并替换' : '配置'
    const reply = (await ask(`\n${services.get(id)} (${id}) · 回车${label}，s 跳过，q 结束 > `)).toLowerCase()
    if (reply === 'q') break
    if (reply !== '' && reply !== 'y') continue
    try {
      const entry = await authorize(id)
      project(id, entry)
      await updateSecrets(doc => { (doc.actions ??= {})[id] = entry }, env)
      console.log('已保存到本机。')
    } catch (err) {
      const code = /^[A-Z0-9_]{2,50}$/.test(err.code || '') ? err.code : '请检查授权或输入格式'
      console.error(`${services.get(id)} 未保存（${code}）。可重试 npm run login -- ${id}`)
      process.exitCode = 1
    }
  }
  console.log('\n查看本机配置请运行 npm run accounts，确认上传请运行 npm run sync。')
}

function gh(args, input) {
  const child = spawnSync('gh', args, {
    input, encoding: 'utf8', timeout: 45000, windowsHide: true,
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_DEBUG: '' },
  })
  if (child.status !== 0) throw new Error('GitHub CLI 访问失败，请检查网络和 gh auth status')
  return child.stdout.trim()
}

async function sync(ids, saved) {
  const selected = ids.filter(id => saved[id])
  if (!selected.length) {
    console.log('没有可同步的账号，请先运行 npm run login。')
    process.exitCode = 1
    return
  }
  const owner = gh(['api', 'user', '--jq', '.login'])
  if (!/^[A-Za-z0-9-]+$/.test(owner)) throw new Error('无法核实个人账号')
  const repo = owner + '/checkin-all'
  const info = JSON.parse(gh(['api', 'repos/' + repo]))
  if (info.full_name !== repo || info.parent?.full_name !== 'LynncX/checkin-all' || !info.permissions?.admin) {
    throw new Error('目标必须是当前账号名下的 LynncX/checkin-all 个人 Fork')
  }
  console.log(`即将写入 https://github.com/${repo} 的 Actions Secrets，覆盖同名项。`)
  console.log('服务', selected.join('、'))
  console.log('仅同步签到所需的授权信息。拥有仓库写权限的人可修改工作流读取这些授权。')
  if ((await ask('确认同步输入 y，其余取消 > ')).toLowerCase() !== 'y') return
  for (const id of selected) {
    try {
      let entry = saved[id]
      // 续期令牌留在本机。新令牌在上传前先持久化，网络失败也可以重试同步。
      if (expired(entry, Date.now() + 5 * 60_000) && ['minimax', 'officeace'].includes(id)) {
        await updateSecrets(async doc => {
          const current = doc.actions[id]
          if (!expired(current, Date.now() + 5 * 60_000)) { entry = current; return }
          if (id === 'minimax') {
            const ns = { buildEnv: 'prod', region: current.region }
            entry = { ...current, ...await refreshCredential(ns, current) }
          } else {
            entry = { cred: await refreshOfficeAce(current.cred) }
          }
          doc.actions[id] = entry
        }, env)
      }
      if (expired(entry)) throw new Error('凭据已过期')
      gh(['secret', 'set', secretName(id), '--repo', repo], encode(id, entry))
      console.log(`${id} 已同步`)
    } catch {
      console.error(`${id} 同步失败。检查网络、有效期及 48 KB 限制，可运行 npm run login -- ${id} 更新。`)
      process.exitCode = 1
    }
  }
  console.log(`运行记录 https://github.com/${repo}/actions/workflows/checkin.yml`)
}

async function main() {
  process.umask(0o077)
  const [action, ...requested] = process.argv.slice(2)
  const ids = requested.length ? [...new Set(requested)] : [...services.keys()]
  if (!['login', 'sync', 'status'].includes(action) || ids.some(id => !services.has(id))) {
    console.log('用法  node bin/cloud.js login|status|sync [服务ID ...]')
    console.log('可选服务', [...services.keys()].join(' '))
    process.exitCode = 2
    return
  }
  const saved = (await loadSecrets(env)).actions || {}
  if (action === 'login') await login(ids, requested.length > 0, saved)
  if (action === 'sync') await sync(ids, saved)
  if (action === 'status') {
    console.log('仅检查本机专用副本，未联网验证。')
    for (const id of ids) {
      const state = !saved[id] ? '未配置' : expired(saved[id]) ? '已过期' : '已保存'
      console.log(`${id.padEnd(15)} ${state}  ${services.get(id)}`)
    }
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
}).finally(() => terminal?.close())
