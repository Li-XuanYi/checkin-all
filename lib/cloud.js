// Actions 专用配置。每个服务单独授权，禁止复制桌面数据目录或整个 secrets.json。
import { randomBytes } from 'node:crypto'
import { Runner } from './runner.js'
import { saveSecrets } from './checkin-secrets.js'
import { saveCredential } from './credentials.js'
import { namespacePaths } from './paths.js'

export const services = new Map([
  ['minimax', 'MiniMax Code'], ['lingxi', 'WPS 灵犀'], ['dumate', '百度 DuMate'],
  ['astudio', 'AStudio'], ['qoder', 'Qoder'], ['trae', 'Trae'], ['doubao', '豆包'],
  ['codearts', '华为 CodeArts'], ['buddy', '腾讯 WorkBuddy'], ['xiaohuanxiong', '商汤小浣熊'],
  ['teleagent', '天翼 AI'], ['officeace', 'OfficeAce'],
])

export const secretName = id => 'CHECKIN_' + id.toUpperCase()
export const manual = new Map([
  ['dumate', 'DuMate Cookie（含 bce-user-info）'],
  ['astudio', 'accountId,token,ssoSessionId（末项可省，英文逗号）'],
  ['qoder', 'Qoder 个人访问令牌 PAT'],
  ['trae', 'Trae Cloud-IDE-JWT'],
  ['doubao', '豆包 Cookie'],
])

export function manualEntry(id, raw, region) {
  const text = raw.trim()
  if (!text || /[\r\n]/.test(text)) throw new Error('输入为空或包含换行')
  if (id === 'astudio') {
    const [accountId, token, ssoSessionId, extra] = text.split(',').map(x => x.trim())
    if (!accountId || !token || extra !== undefined) throw new Error('AStudio 格式有误')
    return { accountId, token, ssoSessionId }
  }
  if (id === 'qoder') return { pat: text, region }
  if (id === 'trae') return { token: text.replace(/^(Cloud-IDE-JWT|Bearer)\s+/i, '') }
  const cookie = text.replace(/^Cookie:\s*/i, '')
  if (!cookie.includes('=') || (id === 'dumate' && !/(^|;\s*)bce-user-info=.+/.test(cookie))) {
    throw new Error('Cookie 格式有误')
  }
  if (id === 'dumate') return { cookie }
  if (id === 'doubao') return { cookie, seed: randomBytes(16).toString('hex') }
  throw new Error('未知服务')
}

// 只选择签到所需的字段。一次性续期令牌不随副本传至云端。
const fields = {
  minimax: 'region accessToken expiresAtMs',
  lingxi: 'wps_sid',
  dumate: 'cookie',
  astudio: 'accountId token ssoSessionId?',
  qoder: 'pat region',
  trae: 'token',
  doubao: 'cookie seed',
  codearts: 'access_key_id secret_access_key security_token? expires_at?',
  buddy: 'access_token region user_id? enterprise_id?',
  xiaohuanxiong: 'cookie token?',
  teleagent: 'token cookie?',
  officeace: 'access secret securityToken expiresAt projectId?',
}

export function project(id, entry) {
  if (!services.has(id) || !entry) throw new Error('未知服务或配置缺失')
  const source = id === 'officeace' ? entry.cred : entry
  const picked = {}
  for (const item of fields[id].split(' ')) {
    const name = item.replace(/\?$/, '')
    const value = source?.[name]
    if (!value && item.endsWith('?')) continue
    const valid = name === 'expiresAtMs' ? Number.isFinite(value) && value > 0
      : typeof value === 'string' && value.trim().length > 0
    if (!valid) throw new Error('配置字段不完整')
    picked[name] = value
  }
  if (picked.region && !['cn', id === 'minimax' ? 'en' : 'intl'].includes(picked.region)) {
    throw new Error('区域有误')
  }
  return id === 'officeace' ? { cred: picked } : picked
}

export function encode(id, entry) {
  const text = Buffer.from(JSON.stringify({ id, entry: project(id, entry) })).toString('base64')
  if (text.length > 48 * 1024) throw new Error('超过单个 Actions Secret 限制')
  return text
}

export function decode(id, value) {
  const doc = JSON.parse(Buffer.from(value, 'base64').toString('utf8'))
  if (doc.id !== id) throw new Error('服务不匹配')
  return project(id, doc.entry)
}

export function expired(entry, now = Date.now()) {
  const expires = entry.expiresAtMs ?? Date.parse(entry.cred?.expiresAt || entry.expires_at)
  return Number.isFinite(expires) && expires <= now
}

export async function install(entries, env) {
  const checkin = { manual: {} }
  for (const [id, entry] of entries) {
    const account = { ...entry, id: '1' }
    if (id === 'minimax') {
      const ns = { buildEnv: 'prod', region: entry.region }
      await saveCredential({ ...ns, ...namespacePaths(ns, env.MINIMAX_DATA_DIR) }, entry)
    } else if (id === 'doubao') checkin.doubaos = [account]
    else if (id === 'qoder') checkin.qoders = [account]
    else checkin.manual[id] = { accounts: [account] }
  }
  await saveSecrets({ checkin }, env)
}

const outcomes = new Map([
  ['claimed', '签到成功'], ['already_claimed', '已领过'], ['no_task', '无活动'],
  ['not_yet', '暂未发放'], ['needs_login', '需重新登录'], ['failed', '失败'],
])
const needsAction = new Set(['配置有误', '需重新登录', '失败'])

function summarize(id, result) {
  // 服务返回值可能含令牌片段、用户昵称或异常正文。只允许输出固定文案。
  const detail = result?.perAccount?.[0] ?? result
  const outcome = detail?.outcome
  if (outcome === 'not_yet' && id === 'xiaohuanxiong') return '未到账，可能需手动验证'
  if (outcome === 'not_yet' && id === 'qoder') return '活动尚未更新'
  if (detail?.ok === false && !['no_task', 'not_yet', 'needs_login'].includes(outcome)) return '失败'
  return outcomes.get(outcome) || '失败'
}

async function execute(entries, env) {
  await install(entries, env)
  return new Runner({ env }).runAll({ only: [...entries.keys()], trigger: 'auto' })
}

export async function daily(env, run = execute) {
  const mode = env.CHECKIN_MODE
  const scope = env.CHECKIN_SCOPE
  if (!['plan', 'run'].includes(mode) || !['all', 'qoder'].includes(scope)) throw new Error('运行参数有误')
  const ids = scope === 'all' ? [...services.keys()] : ['qoder']
  const states = new Map()
  const entries = new Map()
  for (const id of ids) {
    const raw = env[secretName(id)]
    if (!raw) {
      states.set(id, '未配置')
      continue
    }
    try {
      const entry = decode(id, raw)
      if (expired(entry)) states.set(id, '需重新登录')
      else {
        entries.set(id, entry)
        states.set(id, '已配置')
      }
    } catch { states.set(id, '配置有误') }
  }
  if (entries.size && mode === 'run') {
    const results = await run(entries, env)
    for (const id of entries.keys()) states.set(id, summarize(id, results.find(r => r.provider === id)))
  }
  const count = [...states.values()].filter(s => s !== '未配置').length
  const failed = [...states.values()].some(s => needsAction.has(s))
  const summary = [
    mode === 'plan' ? '## 配置预检（没有请求签到接口）' : '## 每日签到',
    '', `已配置 ${count} / ${ids.length} 个服务`, '',
    '| 服务 | 结果 |', '| --- | --- |',
    ...ids.map(id => `| ${services.get(id)} | ${states.get(id)} |`),
    '',
  ].join('\n')
  return { summary, failed, count }
}
