import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { services, daily, decode, encode, install, manualEntry, secretName } from '../lib/cloud.js'
import { listAccounts, loadDoubaos, loadQoders } from '../lib/checkin-secrets.js'
import { activeNamespace, readCredential } from '../lib/credentials.js'
import { Runner } from '../lib/runner.js'

const samples = {
  minimax: { region: 'cn', accessToken: 'sample', refreshToken: 'local-only', expiresAtMs: Date.now() + 86400000 },
  lingxi: { wps_sid: 'sample' },
  dumate: manualEntry('dumate', 'Cookie: bce-user-info=sample'),
  astudio: manualEntry('astudio', 'uid, sample, session'),
  qoder: manualEntry('qoder', 'sample', 'intl'),
  trae: manualEntry('trae', 'Cloud-IDE-JWT sample'),
  doubao: manualEntry('doubao', 'Cookie: uid_tt=sample'),
  codearts: { access_key_id: 'test', secret_access_key: 'sample', security_token: 'test' },
  buddy: { region: 'cn', access_token: 'sample', user_id: 'uid' },
  xiaohuanxiong: { cookie: 'xhx_token=sample' },
  teleagent: { token: 'sample' },
  officeace: { cred: { access: 'test', secret: 'sample', securityToken: 'test', projectId: 'project',
    expiresAt: new Date(Date.now() + 86400000).toISOString(), refreshToken: 'local-only', dpopPrivateJwk: { d: 'local-only' } } },
}
const envOf = (mode = 'run', scope = 'all') => ({
  CHECKIN_MODE: mode, CHECKIN_SCOPE: scope,
  ...Object.fromEntries(Object.entries(samples).map(([id, entry]) => [secretName(id), encode(id, entry)])),
})

test('签到范围覆盖原版全部签到服务，工作流仅包含两个排程且没有 PR 触发器', async () => {
  const ids = new Runner().meta().map(m => m.id).filter(id => id !== 'epic')
  assert.deepEqual([...services.keys()], ids)
  assert.deepEqual(Object.keys(samples), ids)
  const yaml = await readFile(new URL('../.github/workflows/checkin.yml', import.meta.url), 'utf8')
  assert.deepEqual([...yaml.matchAll(/- cron: '([^']+)'/g)].map(m => m[1]), ['0 1 * * *', '5 2 * * *'])
  assert.match(yaml, /github.event.schedule == '5 2 \* \* \*' && 'qoder'/)
  assert.doesNotMatch(yaml, /pull_request|push:|contents: write|secrets.GITHUB_TOKEN/)
  for (const id of ids) assert.ok(yaml.includes(secretName(id) + ': $' + '{{ secrets.' + secretName(id) + ' }}'))
})

test('手动输入检查格式、区域和大小，拒绝配置串用', () => {
  assert.equal(samples.trae.token, 'sample')
  assert.equal(samples.dumate.cookie, 'bce-user-info=sample')
  assert.equal(samples.astudio.ssoSessionId, 'session')
  assert.throws(() => manualEntry('astudio', 'only-one-field'))
  assert.throws(() => manualEntry('dumate', 'a=b'))
  assert.throws(() => encode('qoder', { pat: 'test', region: 'bad' }))
  assert.throws(() => encode('trae', { token: 'x'.repeat(50000) }))
  assert.throws(() => decode('trae', encode('qoder', samples.qoder)))
})

test('十二项配置可恢复为原版格式，排除刷新令牌、私钥和无关字段', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = { CHECKIN_ALL_HOME: dir, MINIMAX_DATA_DIR: join(dir, 'mm'), DSH_CHECKIN_ALL_READONLY: '1' }
  const entries = new Map()
  for (const [id, entry] of Object.entries(samples)) {
    const encoded = encode(id, { ...entry, extra: 'local-only' })
    assert.doesNotMatch(Buffer.from(encoded, 'base64').toString(), /local-only|dpopPrivateJwk|refreshToken/)
    entries.set(id, decode(id, encoded))
  }
  await install(entries, env)
  const ns = await activeNamespace(env.MINIMAX_DATA_DIR)
  assert.equal((await readCredential(ns)).accessToken, 'sample')
  assert.equal(ns.region, 'cn')
  assert.equal((await loadQoders(env))[0].region, 'intl')
  assert.equal((await loadDoubaos(env))[0].cookie, 'uid_tt=sample')
  for (const [id, entry] of entries) {
    if (!['minimax', 'qoder', 'doubao'].includes(id)) {
      const [saved] = await listAccounts(id, env)
      assert.deepEqual(saved, { ...entry, id: '1', name: '' })
    }
  }
  const runner = new Runner({ env })
  assert.equal((await runner.account('officeace')).loggedIn, true)
  const results = await runner.runAll({ only: ['officeace', 'buddy'], dryRun: true })
  assert.deepEqual(results.map(r => r.outcome), ['dry-run', 'dry-run'])
})

test('无凭据和预检均不调用服务，非法参数默认停止', async () => {
  const forbid = () => assert.fail('预检不得触发签到')
  const empty = await daily({ CHECKIN_MODE: 'run', CHECKIN_SCOPE: 'all' }, forbid)
  assert.equal(empty.count, 0)
  assert.equal(empty.failed, false)
  const plan = await daily(envOf('plan'), forbid)
  assert.equal(plan.count, 12)
  assert.equal(plan.failed, false)
  assert.doesNotMatch(plan.summary, /sample|签到成功/)
  await assert.rejects(() => daily({}, forbid))
})

test('09:00 全签，10:05 仅 Qoder，到时未开放不能显示成已签到', async () => {
  for (const scope of ['all', 'qoder']) {
    const result = await daily(envOf('run', scope), async entries => {
      assert.deepEqual([...entries.keys()], scope === 'all' ? [...services.keys()] : ['qoder'])
      return [...entries.keys()].map(provider => ({
        provider, ok: true, outcome: provider === 'qoder' ? 'not_yet' : 'already_claimed',
      }))
    })
    assert.equal(result.failed, false)
    assert.match(result.summary, /活动尚未更新/)
    if (scope === 'qoder') assert.doesNotMatch(result.summary, /Trae|已领过/)
  }
})

test('隔离配置错误、过期和签到失败，摘要不包含服务端内容', async () => {
  const env = envOf()
  env.CHECKIN_QODER = 'sample-bad-secret'
  env.CHECKIN_MINIMAX = encode('minimax', { ...samples.minimax, expiresAtMs: 1 })
  const result = await daily(env, async entries => {
    assert.equal(entries.size, 10)
    assert.ok(!entries.has('minimax') && !entries.has('qoder'))
    return [...entries.keys()].map(provider => ({
      provider, ok: provider !== 'trae', outcome: provider === 'trae' ? 'sample-error' : 'claimed',
      message: '::error::sample', label: 'sample',
    }))
  })
  assert.equal(result.failed, true)
  assert.match(result.summary, /Qoder \| 配置有误/)
  assert.match(result.summary, /MiniMax Code \| 需重新登录/)
  assert.match(result.summary, /Trae \| 失败/)
  assert.match(result.summary, /WorkBuddy \| 签到成功/)
  assert.doesNotMatch(result.summary, /sample|::error::/)
})
