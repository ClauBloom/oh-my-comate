# oh-my-comate

oh-my-comate 为 iDev 内置的 Comate 提供 Read 文本分页和 Skill 按需推荐。两项优化都使用本机 Agent 的独立副本，保留原版 iDev。

**[下载 Read64 独立安装包 · macOS v1.0.0](tools/read/releases/Comate-Read64-macOS-1.0.0.zip?raw=true)** · [SHA-256 校验文件](tools/read/releases/Comate-Read64-macOS-1.0.0.zip.sha256?raw=true) · [随包说明](tools/read/macos/使用说明.txt)

> 双击时看到「未打开“安装.command”」？请先点「完成」，然后按下方的[首次打开说明](#首次打开安装脚本)操作。

## 已实现的运行时优化

| 模块 | 行为 |
| --- | --- |
| [工具 · Read](tools/read/) | 每次最多返回 48 KiB UTF-8 文本，行号和元数据计入预算。跨页时提供下一行和列号，超长单行也可续读。 |
| [工具 · Bash](tools/bash/) | 拒绝固定 `sleep` 前缀，支持 `timeout_ms` 限时终止，并提供 `WaitTask` 等待后台命令。 |
| [工具 · 原子写](tools/atomic-write/) | Edit、Write、ApplyPatch 等写入改为同目录临时文件 + `fsync` + `rename` 的原子替换，保留权限与符号链接。 |
| [Skill 调用](skill-invocation/) | 每次提问按匹配度推荐 0～3 个可见技能，支持主动搜索和按名称读取正文。文件变化时刷新目录缓存。 |

这些模块在本机的独立 Agent 副本里运行。只在插件市场安装仓库或把它放进插件目录，不会替换内置 Read 或改变系统提示词。需要使用下方启动器才能启用这些优化。

独立安装包只启用 Read 分页。需要同时启用 Skill 推荐时，请使用下方的[源码启动方式](#从源码启动-read-和-skill-推荐)。只在插件市场安装仓库或复制到插件目录不会启用这两项优化。

## 安装和使用 Read64

**适用版本**　macOS 上的 iDev 4.6.2 和内置 Comate 4.13.4。已在 Apple 芯片 Mac 验证。安装器使用 iDev 自带的 Node.js，无需另装 Node.js、npm 或使用管理员权限。版本或关键文件不匹配时会停止安装。

### 安装与启动

1. 从可信来源下载 ZIP 和校验文件，放在同一目录。在该目录打开终端运行 `shasum -a 256 -c Comate-Read64-macOS-1.0.0.zip.sha256`，确认显示 `OK`。校验失败时请停止安装。
2. 完整解压 ZIP，保留 `payload` 目录。双击 **安装.command**。如果 macOS 提示无法验证，请按[首次打开说明](#首次打开安装脚本)处理。看到「安装完成」后再启动。iDev 装在其他位置时，请参照[自定义路径说明](tools/read/macos/使用说明.txt)。
3. 在 Finder 按 `⌘⇧G`，输入 `~/Applications/Comate Read64/`，双击 **启动 iDev Read64.command**。首次使用可能需要登录。

**每次使用分页版都要从这个入口启动。** 原版图标和已经打开的窗口仍使用原版。分页版使用独立的编辑器配置和守护进程，部分 Comate 用户数据可能共享。

### 首次打开安装脚本

v1.0.0 的 `安装.command` 未经 Developer ID 签名和 Apple 公证。若弹窗提示「Apple 无法验证」且只有「完成」和「移到废纸篓」两个选项，安装脚本还没有执行。

1. 点「完成」。仅在你信任来源、确认文件未被篡改且设备策略允许时继续。SHA-256 校验只能确认文件与发布版本一致。
2. 打开「系统设置 → 隐私与安全性」，向下滚动至「安全性」，找到 **安装.command** 对应的提示，点「仍要打开」，按系统提示确认。详见 [Apple 的首次打开指引](https://support.apple.com/zh-cn/102445)。
3. 如设备由单位管理且没有放行选项，请联系管理员。若系统提示文件已损坏或含有恶意软件，请停止操作。无需关闭系统安全检查。

如果 Finder 只是把脚本当成文本打开，核实来源并通过上述校验后，也可以在解压目录的终端运行 `/bin/bash "./安装.command"`。只想检查 iDev 兼容性时，在命令末尾加上 ` --check`。

### 在会话里验证分页

在安装目录双击 **验证安装.command** 可重新运行离线检查。要确认当前窗口实际用了分页版，请用该窗口打开解压出的 `示例` 文件夹，在新会话中发送以下请求。

> 只用 Read 读取当前工作区的 Read64-sample.txt，不要用 Bash。第一次只传 file_path，报告返回的 status、endLine 和 next。第二次在同一路径上原样传入 next 的全部字段，报告 startLine、endLine 和 eof。不要输出正文。

在工具调用记录中核对原始返回。包内未修改的 1,000 行样例应有以下结果。

| 调用 | 预期结果 |
| --- | --- |
| 第一次 | `status=partial`，已读至第 653 行，`next={"offset":654}` |
| 第二次 | 第 654 至 1,000 行，`eof=true` |

日常使用时可直接要求 Comate「用 Read 读取指定文件，遇到 partial 按 next 续读」。超长单行的 `next` 可能包含 `column`，续读时要一并传入。原有的 5 MiB 文件输入上限和访问审批仍然生效。模型也可能选择 Bash，`cat` 或 `sed` 读取不会触发 Read 分页。

### 回退与卸载

- **切回原版**　退出分页版，从原 iDev 图标启动。iDev 升级后如校验失败，请先使用原版，等待匹配的补丁。
- **卸载**　保存工作并退出分页版，在安装目录双击 **卸载.command**，输入 `REMOVE` 并回车。整个安装目录会移到废纸篓，请勿把项目放在其中。卸载会保留 `~/.comate` 和 `~/Library/Application Support/iDev-Comate-Read64/`。
| [工具 · Read](tools/read/) | 每次最多返回 48 KiB UTF-8 文本，行号和元数据计入预算。跨页时提供下一行和列号，超长单行也可续读。 |
| [工具 · Bash](tools/bash/) | 拒绝固定 `sleep` 前缀，支持 `timeout_ms` 限时终止，并提供 `WaitTask` 等待后台命令。 |
| [Skill 调用](skill-invocation/) | 每次提问按匹配度推荐 0～3 个可见技能，支持主动搜索和按名称读取正文。文件变化时刷新目录缓存。 |

这些模块在本机的独立 Agent 副本里运行。只在插件市场安装仓库或把它放进插件目录，不会替换内置 Read 或改变系统提示词。需要使用下方启动器才能启用这些优化。

## 从源码启动 Read 和 Skill 推荐

已验证 iDev 4.6.2、Comate 4.13.4、Agent 0.2.1 和 SDK 0.1.0 的 V12 路径。需要 Node.js 22.19 或更高版本、npm、patch 和 shasum。无需安装 npm 依赖。

在仓库根目录运行以下命令。也可以直接双击 [scripts/omc.command](scripts/omc.command) 构建并启动。

```bash
npm test          # 独立单元测试，无需安装 iDev
npm run check     # 只校验本机 iDev 的关键文件版本
npm run build     # 从本机原安装构建副本
npm run verify    # 运行 Read、Bash、原子写、Skill、AgentEngine 和缓存回归
npm run verify:events  # 用本机文件系统验证原生监听
npm run package   # 打包为 dist/oh-my-comate-<version>.zip
npm start         # 在独立 iDev 窗口中加载本地 Agent
```

- **默认路径**　从 `/Applications/iDev.app` 读取原始文件，构建到 `.local/omc/agent`。可通过 `IDEV_APP`、`COMATE_AGENT_HOME` 和 `OMC_HOME` 分别指定应用、原始 comate-agent 及构建目录。只构建分页版见 [Read 模块说明](tools/read/README.md)。
- **使用与回退**　启动器使用独立的配置和守护进程目录，首次可能需要登录。退出该窗口并从原应用图标启动即可切回。原有窗口不受影响。
- **升级**　副本依赖本机 iDev 的组件。升级后重新执行校验，若与支持的版本不符，脚本会停止。需要重新构建时请为 `OMC_HOME` 指定新目录。不要上传生成的运行副本或个人会话。
- **验证范围**　命令行校验使用合成样例和离线模型回复。详见 [Skill 目录验证和性能测量](skill-invocation/README.md)。

## 优化方向

- **工具设计**：改进工具的触发时机、使用规范、安全约束与输出行为（Skills、Hooks、MCP 等）
- **记忆设计**：优化全局/项目记忆的组织结构、写入时机与检索方式
- **上下文管理**：优化上下文的收集、分层、压缩与按需加载策略
- 以及其他对 Comate 现有实现的深度定制与增强

## 设计与边界

仓库保留 Comate 的插件扩展点。运行时模块只修改构建出的本地副本，保留原应用安装文件、系统 Skill 和工具权限检查。插件目录可承载以下组件。

- **Skills / Rules**：规范 Agent 的行为与知识
- **Subagents**：定制专用子智能体与工具集
- **Hooks**：在 `PreToolUse` / `PostToolUse` / `Stop` 等事件上拦截、放行或补充反馈
- **MCP**：接入外部工具与服务

## 目录结构

```
oh-my-comate/
├── tools/read/       # Read 分页逻辑、差异补丁和验证脚本
├── tools/bash/       # Bash sleep 拦截、timeout_ms 和 WaitTask 实现与验证
├── tools/atomic-write/ # 文件写入的临时文件 + rename 原子替换与验证
├── skill-invocation/ # Skill 推荐、搜索、缓存和文件监听
├── scripts/          # 组合构建入口、校验清单和启动器
├── package.json      # 本地测试和构建命令
├── plugin.json   # 插件清单（必需）
├── skills/       # 技能：每个技能一个子目录，含 SKILL.md
├── agents/       # 子智能体：<agent-name>.md（YAML frontmatter + prompt）
├── hooks/        # hooks/hooks.json（事件驱动自动化）
├── rules/        # 规则：<rule-name>.mdr（YAML frontmatter + 规范）
├── mcps/         # MCP server 配置
└── README.md
```

`skills/` 用来放可被 Comate 发现的技能定义。`skill-invocation/` 用来维护选择和调用这些技能的实现。

## 安装插件组件

Comate 会从以下目录自动发现插件——无需单独的注册步骤：

- 项目级：把本仓库复制或软链到 `<workspace>/.comate/plugins/oh-my-comate/`
- 个人级：复制或软链到 `~/.comate/plugins/oh-my-comate/`
- 远端：在 Comate 插件市场 UI 填写 git URL 安装

软链示例：

```bash
mkdir -p "$HOME/.comate/plugins"
ln -s "$PWD" "$HOME/.comate/plugins/oh-my-comate"
```

不要通过创建 `.comate/plugin.json` 来启用插件——该文件只记录已禁用的插件名单。

## 版本与发布

插件版本同时记录在 `plugin.json` 和 `package.json`，打包产物的文件名也使用该版本：

```bash
npm run version:check          # 校验两个 manifest 的版本一致
npm version patch              # 更新 package.json，自动同步 plugin.json，并提交版本和 vX.Y.Z tag
node scripts/version.mjs set 0.2.0  # 直接设置两个 manifest 的版本
npm run package                # 生成 dist/oh-my-comate-<version>.zip
```

`npm version` 会触发 `version` 生命周期脚本，把 `package.json` 的新版本同步到 `plugin.json`；也可以使用 `version:set`。打包脚本会校验版本一致，并打印 ZIP 的 SHA-256。

GitHub Actions：

- **CI**（`.github/workflows/ci.yml`）在 push 和 PR 上校验版本、运行单元测试、检查 `scripts/omc.command` 语法并打包插件，上传 ZIP artifact。
- **Release**（`.github/workflows/release.yml`）在推送 `vX.Y.Z` tag 时触发，也支持手动指定已有 tag。流程会校验 tag 与 manifest 版本一致、运行测试和打包，并通过 `gh` 创建或更新 GitHub Release，上传 `dist/oh-my-comate-<version>.zip`。

## 开发

通过 `create-plugin` skill（或 `create-skill` / `create-subagent` / `create-rule`）创建组件，或手动参照
`~/.comate/skills/.system/create-plugin/references/` 编写：

| 组件 | 路径 | 说明 |
|------|------|------|
| Skill | `skills/<name>/SKILL.md` | YAML frontmatter：`name`、`description`（3+ 触发短语）、`version` |
| Agent | `agents/<name>.md` | YAML frontmatter：`name`、`description`，可选 `model`、`tools` |
| Hook | `hooks/hooks.json` | 事件配置（`PreToolUse`、`PostToolUse`、`Stop` 等） |
| Rule | `rules/<name>.mdr` | YAML frontmatter：`description`、`alwaysApply`、`globs` |
| MCP | `mcps/<server>.json` | stdio / SSE / HTTP / WebSocket server |

Hooks 的改动需要重启会话生效；其他组件改动后重新加载 IDE 即可。
