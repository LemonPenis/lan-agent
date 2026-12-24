# LAN Agent 代理工作指南

## 用户要求在本机安装

先阅读 [INSTALL.md](INSTALL.md)，按用户的角色只选择一个安装目标。安装流程到客户端启用和状态核对才算完成。用户只想安装或试用时，不需要提交、推送代码或改动仓库设置。

- DeepSeek Harness 操控端选 `deepseek`，生成本地插件包后再用 Harness 的插件管理器安装并启用。
- Codex 操控端选 `codex`，同时需要两种控制插件时选 `both`。
- 只用本机 Codex 接收任务选 `receiver`。用独立窗口直接发送也可以选这个目标。

## 维护代码

- 变更配对、项目权限、消息同步、安装流程或工具接口时，补充相关测试，更新 [使用说明](README.md) 和 [安装手册](INSTALL.md)。文档应区分安装、启用、已配对和真实双机执行。
- 从根目录运行 `npm test`。测试使用临时用户目录、本机回环、真实 Codex 客户端和本地模拟模型响应。不要用真实配对数据跑自动化测试。
- 有 DeepSeek Harness 桌面版时，将 `LAN_AGENT_DSH_ROOT` 指向其安装目录内的 `resources/app/dsh` 再运行 `npm test`。该目录应包含 `node_modules/@deepseek-ai/dsh-mcp-client`。未指定时会跳过依赖 Harness 本机库的集成测试。测试不需要 DeepSeek 登录资料。
- 变更 Windows 窗口或打包逻辑时，在 PowerShell 运行 `./scripts/build.ps1 -Preview`。检查 WPF 自测和输出。发布新程序版本时核对 npm、Codex、DeepSeek、MCP、桌面版本与文档保持一致。

## 同步上游版本

适用于维护者已授权推送的版本更新。上游为 [LemonPenis/lan-agent](https://github.com/LemonPenis/lan-agent)，默认分支为 `main`。其他副本和派生仓库按各自所有者的要求处理。

1. 核对远端、当前分支和待提交内容。`main` 仅提交本次相关的源代码、测试、插件模板和说明。正式发布的预编译程序使用独立的 `windows-x64` 分支。保护用户原有改动。
2. 版本更新完成后运行对应测试，核对变更，再将本次提交同步到 GitHub。禁止上传本机安装目录、配对凭据、会话、下载文件、日志、截图和测试用户配置。
3. 正式版本必须包含同一次提交的签名清单。先暂存审核过的所有源码、测试和文档，再在原发布者的 Windows 账户运行 `./scripts/release.ps1`。该脚本签署 Git 暂存区的文件，从同一归档构建 Windows 程序并签署关联源码清单摘要的 Windows 清单。发布私钥只保存在 Windows 用户密钥库。不要重新初始化或替换公钥。将 `updates/release.txt` 和 `updates/release.sig` 一并暂存。若又改了文件，重新签名。
4. 运行 `npm test` 和 `./scripts/build.ps1 -Preview`。对暂存区执行 `git -c core.autocrlf=false archive --format=zip --prefix=lan-agent-main/ --output=dist/check.zip (git write-tree)`，再运行 `./dist/build/Preview.exe --verify dist/check.zip` 核验签名、文件及构建。若项目缺少对应的签名身份，不要声称可以自动更新。
5. 运行 `./dist/build/Preview.exe --verify-binary dist/windows-x64.zip dist/check.zip`，检查 Windows 签名、版本、文件内容和源码对应关系。制作正式便携包时使用 `./scripts/portable.ps1 -Signed`，避免混入重新编译的文件。
6. 推送前核对上游两个分支的最新提交。遇到并发更新先检查差异，保留双方改动。不要强制推送。将签名源码提交同步到 `main`，再把同次签名生成的 `dist/windows-x64/` 内的 `LAN-Agent.exe`、`windows.txt` 和 `windows.sig` 三个文件原样放在 `windows-x64` 分支根目录，不要加入其他文件。
7. 用 `./dist/build/Preview.exe --verify --online` 核对从 GitHub 下载的两个签名包及版本对应关系。确认 GitHub 分支已经指向所发提交，向维护者报告链接、验证结果和未验证项。若被权限或网络阻塞，说明尚未同步的内容。
