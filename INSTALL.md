# LAN Agent 0.7.0 安装手册（供本机代理使用）

用户说“帮我把这个仓库里的插件装到电脑上”时，在**当前这台电脑**完成以下流程。用代理自己的本机执行能力操作，用户无需输入命令。只安装用户需要的组件。普通浏览、代码审查和测试均不需要安装。

## 已经拿到 Windows 便携包

完整解压 `LAN-Agent-0.7.0-Windows-x64.zip`，保留 `runtime/node24` 及许可文件。双击 `LAN-Agent.exe`，按[快速开始](QUICKSTART.md)分别设置显示名称、选择角色。使用独立窗口不要求系统预装 Node.js，不要求安装控制插件。首次接收前需要本机 Codex 可用并登录。若需操控端插件，使用“插件管理”并按第 4 节复核。已有 0.6.0 可用“一键更新”。GitHub 的源码 ZIP 请按下方步骤构建。

## 1. 先确定这台电脑的角色

**操控端**是发起会话的电脑，**被控端**是运行 Codex 完成任务的电脑。两台电脑可以互换角色。每个方向单独配对和授权。

| 用户想做什么 | 选哪个目标 | 安装后还有什么要做 |
| --- | --- | --- |
| 在 DeepSeek Harness 给另一台电脑的 Codex 发消息 | `deepseek` | 在 Harness 注册、启用生成的本地插件包 |
| 在 Codex 给另一台电脑发消息 | `codex` | 核对 Codex 插件注册结果 |
| 两个客户端都要发送 | `both` | 完成以上两项 |
| 只让本机的 Codex 接收任务 | `receiver` | 核对 Codex 可用，交付窗口链接 |
| 只用独立窗口直接对话、发图片和视频 | `receiver` | 交付窗口链接，若要发视频再检查 FFmpeg 和 FFprobe。发送时无需本机模型 |

用户指定的角色优先。未指定时，当前代理为 DeepSeek Harness 选 `deepseek`，当前代理为 Codex 选 `codex`。只有分不清角色时再询问。每个目标都含独立窗口，可以兼任被控端。安装独立窗口只需选 `receiver`。操控端只发送消息时无需 Codex、DeepSeek Harness 或模型账号。被控端接收任务时需要本机的 Codex 执行环境。

## 2. 获取源码并检查环境

- 在 Windows x64 上检查 `node --version`，需要 Node.js 24 或更高版本。还需要系统的 Windows PowerShell 和 .NET Framework 4.x。脚本调用系统 C# 编译器，不需要安装 npm 依赖。
- Codex 操控端需要支持 `codex plugin`。被控端需要本机 Codex 通过 ChatGPT 登录，并支持实验性 `isolatedDynamicTools`。已测试 Codex CLI 0.179.0。若 PATH 中没有 codex，安装器也会查找 Windows 上的 OpenAI.Codex 应用。不要读取登录文件、索取密钥或自动切换账号。
- 被控端账号须支持 `gpt-6.3-astra` 的 `xhigh` 档位。从 0.4.0 起，启动接收时会核对可用模型，执行时再检查实际隔离线程，不会修改全局偏好或切换到其他模型。
- 操控端若要发视频，请检查 `ffmpeg.exe` 和 `ffprobe.exe` 在 PATH 的同一目录或 `%ProgramFiles%\FFmpeg`。缺少时说明还需安装 FFmpeg，按用户权限处理。图片和文字聊天不需要这两个组件。
- 从 [上游仓库](https://github.com/LemonPenis/lan-agent) 获取源码。已有对应检出目录时先核对来源、版本和本地修改，无需重复克隆。如需下载，可使用下面的 PowerShell 命令创建独立目录。不要将安装源码放入将要共享的项目文件夹。

```powershell
$dest = Join-Path $env:TEMP ("lan-agent-" + [guid]::NewGuid())
git clone --depth 1 --branch main https://github.com/LemonPenis/lan-agent.git $dest
if ($LASTEXITCODE -ne 0) { throw "下载未完成" }
Set-Location -LiteralPath $dest
git rev-parse HEAD
node --version
```

没有 Git 时可用 GitHub 的 **Code → Download ZIP** 获取源码，解压后进入包含 `package.json` 和 `scripts` 的根目录。记录来源和版本，先核对安装脚本。若缺少前置条件或本机策略阻止执行，明确指出阻塞项，保留原有安全设置。

## 3. 只运行所选目标的一条命令

| 目标 | 从仓库根目录执行 |
| --- | --- |
| `deepseek` | `node scripts/setup.mjs --target=deepseek` |
| `codex` | `node scripts/setup.mjs --target=codex` |
| `both` | `node scripts/setup.mjs --target=both` |
| `receiver` | `node scripts/setup.mjs --target=receiver` |

检查退出码。所有目标都会生成当前用户的 `%USERPROFILE%\.lan-agent\LAN-Agent.exe`。控制插件还会在临时空白配置中验证 MCP 握手、10 项工具和未配对状态。**安装器显示检查通过，只证明插件进程可启动。** 还要完成以下客户端注册和验证。

若用户已使用 0.3.0，请在两台电脑分别更新窗口。保留原有配对、聊天记录与下载目录，关闭旧进程后再运行。不要把运行中的旧版本误认为新版。

## 4. 完成当前目标的注册

### DeepSeek Harness

1. 使用安装器输出的绝对路径。目录应为 `%USERPROFILE%\.lan-agent\deepseek-bundle`，其中有 `package.json`、`cordis.patch.yml` 和 `src/main.mjs`。不要把百分号变量原样传给插件管理器。仓库根目录和 `deepseek/` 模板均不能直接安装。
2. 在 Harness 代理中使用 `plugin_manager`，令 `action` 为 `install_bundle`，`target` 为上一步的完整目录。若缺少该工具，使用“插件 → 添加插件 → 安装第三方插件”，输入同一目录，安装后选择“立即启用”。按客户端要求取得必要的确认。不要直接编辑 Harness 的用户配置。
3. 在插件详情核对 **LAN Agent · 远程项目 → MCP 客户端 → 运行中**。有工具列表时核对 `mcp__lan_agent__remote_status` 和 `mcp__lan_agent__remote_ask`。仅生成插件包而没有注册或启用时，向用户明确标注当前进度。Harness 会链接到此目录，保留该目录。

### Codex

安装器已创建用户级插件源 `lan-local` 并通过 Codex CLI 安装 `lan-agent@lan-local`。在“插件管理”点“检测并核对注册”，或运行 `codex plugin list --marketplace lan-local --json`，核对实际注册的插件标识、版本和启用状态。磁盘上存在文件不代表已经启用。安装失败时根据提示核对用户目录写权限、磁盘空间和 Codex 的插件命令支持情况。若新工具尚未出现在当前聊天中，重新打开客户端并新建聊天，检查 `$lan-agent`。有 App Server 接口时，通过 `mcpServerStatus/list` 核实该插件有 10 项工具且无加载错误。不要编辑 Codex 缓存或内部数据库。

### 只接收任务或只用窗口

检查安装目录内的 `LAN-Agent.exe` 存在且版本与源码一致。若要接收，确认 Codex 可用且用户已经用 ChatGPT 登录。首次点“开始接收”会检查登录，收到任务时会检查工具隔离。独立窗口不依赖本机控制插件。

## 5. 验收并交付

- 给用户可点击的本机窗口绝对路径、所装版本、目标、客户端状态和待完成步骤。安装本身不需要建立配对、发送消息、启用接收或修改防火墙。
- 新装未配对时，`remote_status` 返回 `paired: false` 属正常结果。已配对时查询会连接被控端。请在用户要求检查连接后调用。核对 `scope` 为 `project-files-v1`，`media` 为 `1`，`model` 为 `gpt-6.3-astra`，`effort` 为 `xhigh`。查状态不会创建聊天。
- 真正验证新建对话时，先获得发送任务的授权。第一次调用 `remote_ask` 只传 `prompt`，保存返回的 `id`。如果是 `confirming`，需要被控端本机确认。如果是 `running`，用 `remote_sync` 和同一 `id` 等待。不要因超时重复发送。成功时返回 `completed`、被控端回复和 `mirror` 本地记录路径。续聊使用原 `id`。
- 操控端在“会话与文件 → 我发送的”查看，被控端在“会话与文件 → 本机接收”查看。DeepSeek 发起的任务不会自动写入 Codex 侧栏“远程项目”。[配对和首次对话示例](README.md#第一次连接)

## 在线直连

- 首次在被控端选择专用项目与文件权限，点“开始接收”。操控端请求连接后，在被控端核对校验字样，选择“配对并开启直连”。已经配对的用户在被控端点一次“开启直连”即可。安装代理不要代替用户启用长期授权。
- 直连仅在被控端窗口打开时可用。以后打开窗口会自动恢复同一项目、网卡和文件权限。操控端无需再调用 `remote_discover` 或 `remote_pair`，可直接使用窗口或插件。用户要求检查在线状态时，`remote_status` 返回 `direct: true` 表示直连已启用。联网成功与真实任务执行分别核验。
- 继续添加其他操控端时，在被控端点“添加操控端”，分别核对并授权。每台电脑同时连接一台被控端。一个被控端最多保存 32 台操控端，逐台显示名称、地址、最近在线状态、忙碌状态与授权方式。会话分开保存，但项目文件共享，同一时间只执行一项任务。
- “暂停接收”到下次打开窗口为止。“关闭直连”撤销指定电脑的长期授权。“移除”仅撤销选中电脑的配对。“全部重新配对”会更换所有凭据。更换项目后不得沿用旧项目的直连许可。下载整个项目仍需被控端每次批准。详见[在线直连](README.md#在线直连)。

## 升级和下载

- 0.4.x 或更早的窗口首次升级时，先正常关闭，沿用原安装目标执行上面的安装流程。可从[完整源码 ZIP](https://github.com/LemonPenis/lan-agent/archive/refs/heads/main.zip)解压到新目录，打开其中含 `package.json` 的目录。不要在旧代码上合并解压，也不要把源码 ZIP 当作可执行文件或 Harness 插件包。
- 0.5.0 起，在每台电脑停止接收、完成传输并处理草稿，点窗口左下角 **一键更新**。程序从 `codeload.github.com` 获取上游的签名源码，经内置公钥和逐文件校验后使用本机 Windows PowerShell 及 .NET Framework 构建，在原位置更新当前程序并重启。版本相同或较旧时不会替换。只需保存源码时选 **插件管理 → 下载源码 ZIP**。
- 保留配对和记录。新版启动后会尝试刷新已有的 Codex 插件及 DeepSeek 本地插件目录。重启使用中的客户端并按第 4 节复核，单独复制的程序请分别检查版本。已开启直连的被控端打开新版后会自动恢复接收。
- 两端均升级后，操控端可在 **会话与文件 → 我发送的** 打开当前连接，点 **下载项目 ZIP**。每次被控端单独批准才会发送。文件范围、排除项及容量限制见 [使用说明](README.md#一键更新和下载)。此操作只在独立窗口提供。
- 若验证失败，不要跳过签名或改用来源不明的程序。检查网络、版本、可写目录和脚本运行策略，若上游尚未发布完整签名版本，保留当前版本。

## 维护和排查

| 现象 | 处理 |
| --- | --- |
| 操控端提示模型或媒体不匹配 | 核实被控端正在运行 0.4.0 或更新版本，使用支持 GPT-6.3 Astra 极高档的账号 |
| 首次找不到设备 | 被控端开始接收后，操控端在两分钟内查找。邀请过期可点“允许配对”或“添加操控端”。确认两端能接收同一局域网的广播 |
| 已配对但直连失败 | 在操控端点“检查连接”，核实被控端正在接收、该设备已获授权、项目、Codex 登录和网卡可用。地址变动时点“修复地址”。任务用 TCP 47661，同网段找回地址另用 UDP 47661，不要自动重发任务 |
| 被控端有设备但操控端没有已保存配对卡片 | 在被控端点“添加操控端”单独重新配对，连接验证成功后再移除失效的旧条目 |
| 能查状态，发送时提示隔离版本不符 | 在被控端关闭旧的接收窗口，启动安装目录内的新版，必要时按界面重新配对 |
| Harness 已安装但无工具 | 核实已启用、MCP 组件运行中，检查本机生成的目录及 Node.js 是否仍存在，在新聊天中刷新工具 |
| 更新时文件正被占用 | 正常关闭旧窗口后重试，不强制结束任务。复用本机用户目录，先检查插件版本和来源，避免重复注册 |
| 用户要求卸载 | 先在相应客户端停用、移除插件。被控端停止接收。若需撤销旧连接，在被控端移除对应操控端。除非明确要求，保留对话副本和下载文件 |

开发与发布说明见 [AGENTS.md](AGENTS.md)。
