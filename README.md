# oh-my-comate

oh-my-comate 通过 Comate 插件提供文件读取、编辑和 Bash，使用普通 iDev 图标启动。插件不修改 iDev 或 Agent SDK，也不依赖补丁副本。

## 快速开始

需要 Node.js 22.19+（iDev 的 PATH 中须有 `node`）、`/bin/bash` 和支持 MCP、PreToolUse、审批的 Comate。只在信任的项目中启用。在本仓库或解压后的 `oh-my-comate` 根目录运行：

```bash
npm run plugin:install -- "/绝对路径/目标项目"
```

省略目标路径会安装到当前项目。安装器只复制运行所需的文件到目标项目的 `.comate/plugins/oh-my-comate/`，不覆盖已有安装。重开该项目和 Comate 会话，在 `/mcp` 检查 `omc` 下的五个工具。项目同名插件优先于个人副本。升级或恢复原生工具时，将此目录移出 `plugins/`，按需重新安装，再重开项目。不要只停 MCP 而保留拦截 Hook。

## 插件工具

| 原生调用 | 插件工具 | 说明 |
| --- | --- | --- |
| `Read` | `mcp__omc__Read64` | `file_path` 读取现有 UTF-8 文本。返回快照 ID 和最多 64 KiB 的分页正文。续读传 `snapshot` 与 `metadata.next` 的全部字段。 |
| `Edit` | `mcp__omc__EditSafe` | 必须带同一文件的 `snapshot`、`old_string`、`new_string`。精确匹配，批量改用 `replace_all: true`。写入前检查冲突，通过同目录临时文件原子替换。 |
| `Bash` | `mcp__omc__BashEnhanced` | 传 `command`，可设 `working_directory`、`timeout_ms`、`run_in_background`。默认和最大执行时长 10 分钟。拒绝固定 sleep 前缀。 |
| 插件后台任务 | `mcp__omc__WaitTask`、`mcp__omc__StopTask` | 仅接受本连接的 `task_id`。等待默认 30 秒，等待超时不停止命令。任务输出在内存中保留尾部，主动等待获取结果，断开连接时终止运行中的任务。 |

主会话中原生工具名可能仍然可见。`PreToolUse` 在执行前拒绝上述三项原生调用及其别名，规则引导模型改用插件。拒绝不是自动转发。其他原生工具不受影响。插件快照不写入原生文件缓存，不要混用原生覆盖写入。插件不提供图片、表格等原生预览。

**授权与范围**：保持 MCP 与插件 Hook 同时开启。Hook 对读取、编辑和执行命令请求宿主确认，权限由宿主决定。不要将服务单独配置为免审批。文件工具仅支持传入的单个工作区，拒绝 `.git`、`.comate`、符号链接、多重硬链接和超过 5 MiB 的文件。Bash 只限制初始工作目录，**不是沙箱**，命令以当前用户权限执行，可能访问工作区外的资源。

快照保存在本次连接内，最多 128 个。文件被其他进程修改后须重新读取。撤销最近一次插件编辑：向 `EditSafe` 传 `file_path`、该次编辑返回的 `snapshot` 和 `undo: true`。它不接入 iDev 原生撤销历史。

## 旧版 Agent 副本（可选）

旧版脚本和 Read64 独立安装包仍保留，用于需要原生工具集成或 Skill 推荐的场景。它们与上述插件是两条独立路径。要测试旧版原生工具，请先移出插件，避免拦截。

双击 `scripts/omc.command` 启动旧版独立窗口，仅此模式需要构建副本。

| 模块 | 用法 |
| --- | --- |
| [Read 分页](tools/read/) | 每页最多返回 64 KiB 文本。遇到 `partial` 时按 `next` 续读，超长单行也能接着读。 |
| [Bash 与 WaitTask](tools/bash/) | 用 `timeout_ms` 限制命令运行时间。后台任务用 `WaitTask` 等待，任务结束就返回，无需预估 `sleep` 时长。 |
| [原子写入](tools/atomic-write/) | Write、Edit 和 ApplyPatch 写入普通文件时，先写完临时文件再原子替换。多文件补丁按文件生效，不保证整体提交。 |
| [Skill 推荐](skill-invocation/) | 每次提问最多推荐 3 个相关技能，也可主动搜索，按需加载技能正文。 |

## 开发与发布

在 Git 工作区中运行：

```bash
npm test                # 运行独立单元测试
npm run verify:plugin   # 在临时项目安装插件，用本机原版 iDev 的 Hook 与 MCP 加载器验证
npm run verify          # 构建或复用本地 Agent 副本，运行集成验证
npm run version:check   # 核对 package.json 和 plugin.json 的版本
npm run package         # 生成 dist/oh-my-comate-<版本号>.zip
```

发布时，用 `npm run version:set -- 0.2.0` 同步两个清单的版本号（以 `0.2.0` 为例）。提交两个清单后，给该提交打上 `v0.2.0` 标签并推送标签。GitHub Actions 会核对版本、运行测试、打包并将 ZIP 上传到 GitHub Release。
