# 由代理安装 LAN Agent

适用于用户明确要求安装或更新本机 LAN Agent 的场景。普通浏览、代码评审、克隆和测试都不需要安装。以下命令由有本机操作权限的代理执行，使用者无需打开终端。

## 选择安装目标

用户指定的目标优先。只要求“安装这个插件”时，Codex 中选 codex，DeepSeek Harness 中选 deepseek。两者都要求时选 both。只接收任务或只用独立窗口时选 receiver。若无法确定当前代理，先询问安装目标。

1. 从 [LemonPenis/lan-agent](https://github.com/LemonPenis/lan-agent) 获取源码。可将仓库克隆到新的本地目录。不要覆盖已有文件或把代码放进要共享的项目。记录检出的提交号并查看安装脚本。默认分支会更新。
2. 检查 Windows x64、Node.js 24+、系统自带 Windows PowerShell 和 .NET Framework 4.x。Codex 控制端还需支持 `codex plugin` 的客户端。执行端通过 ChatGPT 登录 Codex，并需支持 App Server 的实验性隔离工具。安装不需要读取登录文件。缺少前置条件或系统策略拒绝时说明具体原因，保留原有安全设置。
3. 从仓库根目录按下表**只选一行**运行。无需 npm install。构建脚本使用系统的 C# 编译器，安装到当前 Windows 用户的 `%USERPROFILE%\.lan-agent`。

| 目标 | 安装命令 |
| --- | --- |
| Codex 插件与桌面窗口 | `node scripts/setup.mjs --target=codex` |
| DeepSeek Harness 本地插件包与桌面窗口 | `node scripts/setup.mjs --target=deepseek` |
| 两种插件与桌面窗口 | `node scripts/setup.mjs --target=both` |
| 仅桌面窗口 | `node scripts/setup.mjs --target=receiver` |

## 完成注册并验证

**Codex**　安装器创建用户级本地插件源 lan-local，通过 Codex CLI 注册 `lan-agent@lan-local`。核实输出版本和安装路径。重新打开 Codex 后，可在新聊天用 `$lan-agent`。如可用，通过 `mcpServerStatus/list` 核实插件有 10 项工具且无加载错误。勿直接改写 Codex 缓存或内部数据库。

**DeepSeek Harness**　安装器会生成匹配本机路径的独立插件目录。继续用 Harness 自带 `plugin_manager`，操作 `install_bundle`，target 使用安装器输出的绝对目录，即本机用户目录下的 `.lan-agent\deepseek-bundle`。按应用流程启用并验证。没有该工具时，在“插件 → 添加插件 → 安装第三方插件”填入这个目录，安装后点“立即启用”。详情中应显示 LAN Agent · 远程项目，MCP 客户端运行中。不要直接安装仓库根目录或模板目录，不要手改 Harness 的配置文件。已存在时先核对版本和来源，避免重复安装。

**本地验证**　插件安装器已用临时空白配置检查 MCP 握手、工具清单与未配对状态。首次安装未配对时，`remote_status` 返回 `paired: false` 属正常结果。已配对时，实际查询会联系对端。安装无需发送任务、建立配对、启动接收、开放防火墙或索取密钥。桌面程序位于 `%USERPROFILE%\.lan-agent\LAN-Agent.exe`，也可通过插件的 `remote_panel` 打开。请把本机可点击的路径、验证结果和未完成的步骤交给用户。

## 维护

- 升级时若 Windows 提示程序占用，请先保存工作并正常关闭旧窗口。不要强制结束接收中的会话。新版本重用相同用户目录，升级旧配对时会要求再次确认。
- 卸载时在对应客户端停用并移除 LAN Agent 插件。接收端停止接收，需撤销配对时先重新配对。历史和下载文件独立保留。不要在未获用户授权的情况下清除配对、聊天记录或下载目录。
- 开发测试可运行 `npm test`。测试使用临时目录、本地回环、真实 Codex CLI 和模拟的模型响应，不需要调用线上模型。Windows 桌面构建和视图自测在 PowerShell 运行 `./scripts/build.ps1 -Preview`。
