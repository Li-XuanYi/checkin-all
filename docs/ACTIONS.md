# 用 GitHub Actions 每天签到

在个人 Fork 的 `main` 分支运行。北京时间 09:00 尝试全部已配置的签到服务，10:05 只检查 Qoder，兼顾原版按 10:00 更新活动的逻辑。程序先看活动状态再决定是否领取。GitHub 可能延迟整点任务，公共仓库连续 60 天无活动可能停用定时任务。详见 [GitHub 定时触发说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)。

## 首次登录

在本仓库根目录打开 PowerShell。使用 Node.js 24、GitHub CLI 和 Chrome 或 Edge。项目使用 Node.js 内置模块，无需安装依赖。若当前终端拦截 `npm.ps1`，把 `npm` 换成 `npm.cmd`。

```powershell
npm run login
npm run accounts
npm run sync
```

1. `login` 逐个询问服务，回车开始，`s` 跳过，`q` 结束。已配置的服务默认跳过。每个服务保存一个账号，点名单独登录会在成功后替换该服务的旧配置。
2. `accounts` 只检查本机专用副本。手动录入的值只做格式检查，需要实际运行才能确认平台接受它。
3. `sync` 检查 `gh` 当前的 GitHub 账号，目标必须是该账号名下且上游为 `LynncX/checkin-all` 的 `checkin-all`。核对目标和服务后输入 `y`，程序经标准输入逐个调用 `gh secret set`。只更新已选服务的同名 Secret，未选的保持原样。若 `gh auth status` 显示未登录，请先运行 `gh auth login --hostname github.com --web`。

## 各平台的登录方式

| 服务 ID | 平台 | 在向导里完成的操作 |
| --- | --- | --- |
| `minimax` | MiniMax Code | 选国内版或国际版，在浏览器完成设备码授权 |
| `lingxi` | WPS 灵犀 | 在弹出的独立浏览器窗口登录 |
| `dumate` | 百度 DuMate | 输入本人的 Cookie，需包含 `bce-user-info` |
| `astudio` | AStudio | 输入本人的 `accountId,token,ssoSessionId`，第三项可省 |
| `qoder` | Qoder | 选择区域，输入本人在 Qoder 签发的个人访问令牌（PAT） |
| `trae` | Trae | 输入本人有效的 Cloud-IDE-JWT |
| `doubao` | 豆包 | 输入本人当前会话的 Cookie |
| `codearts` | 华为 CodeArts | 在浏览器完成华为云授权，允许本机回调 |
| `buddy` | 腾讯 WorkBuddy | 选择区域，在浏览器完成授权 |
| `xiaohuanxiong` | 商汤小浣熊 | 在独立窗口登录。若当日领取要求验证码，请到官网手动完成 |
| `teleagent` | 天翼 AI | 在弹出的独立浏览器窗口登录 |
| `officeace` | OfficeAce | 在浏览器完成华为云授权 |

Epic 是免费游戏提醒，未加入签到。自定义服务不在本工作流内。请只使用自己有权操作的账号，并遵守各平台的活动规则。

## 验证、更新和停用

```powershell
# 只更新一个或几个服务
npm run login -- qoder buddy
npm run sync -- qoder buddy

# 在本仓库执行，预检只跑测试和检查配置
gh workflow run checkin.yml -f mode=plan

# 立即签到，会领取符合条件的奖励
gh workflow run checkin.yml -f mode=run
gh run list --workflow checkin.yml --limit 5
```

也可以在 GitHub 的 **Actions → 每日签到 → Run workflow** 中选择模式。查看运行摘要，未配置、无活动和暂未发放均不算签到成功。只有 `plan` 模式运行全套测试，`run` 模式才请求签到服务。失败、配置有误和识别出的过期凭据会让任务报错，其余服务继续。

- MiniMax、OfficeAce 的一次性续期凭据仅留本机。云端临时授权到期后运行 `npm run sync -- minimax officeace` 尝试在本机续期并同步。若续期失败或其他服务过期，请重新登录对应服务后再同步。需要设备确认或限制云端 IP 的平台可能需手动处理。
- 要停止单个平台，删除仓库 **Settings → Secrets and variables → Actions** 下对应的 `CHECKIN_服务ID大写`，例如 `CHECKIN_TRAE`。后续同步请点名其他服务，避免再次写入该项。要暂停全部，禁用 **每日签到** 工作流。原版 `time`、`on` 和 `off` 仅影响本机。
- 如果从别处再次 Fork，请在自己的仓库确认 Actions 已开启，并仅在自己的信任分支运行。更换上游版本时保留本 Fork 的云端文件和测试。

## 凭据边界

- Windows 本机专用文件在 `%LOCALAPPDATA%\checkin-all-actions\secrets.json`，其他系统默认在 `~/.local/share/checkin-all-actions/secrets.json`。这是本地明文文件，请保护当前系统账号。向导不读取现有桌面客户端或其他签到工具的凭据。不要将凭据文件、登录链接、Cookie、令牌粘贴到聊天、Issue 或仓库。
- GitHub 端每个服务独立使用一个 [Actions Secret](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)，单个上限 48 KB。Base64 仅用于传输编码。登录后只有在确认同步时才将需要的字段交给 [GitHub CLI](https://cli.github.com/manual/gh_secret_set)。
- 工作流只在主分支手动或定时触发，仓库令牌仅有读取代码权限。云端使用临时目录，不上传凭据文件、缓存或原始日志。公开摘要会显示哪些服务已配置及其签到结果。能修改仓库工作流或执行代码的人仍可能接触授权，请严格控制写权限。发现异常时请在各平台撤销相关授权。
