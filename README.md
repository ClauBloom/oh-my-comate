# oh-my-comate

oh-my-comate 为 Comate Agent 增加大文件分页、命令超时、原子写入和按需技能推荐。所有改动都在本地 Agent 副本中生效，不修改原始安装。

## 快速开始

1. 从 [GitHub Releases](https://github.com/ClauBloom/oh-my-comate/releases) 下载 `oh-my-comate-<版本号>.zip` 并解压。
2. 在 Mac 上用 Comate 打开解压后的 `oh-my-comate` 文件夹。
3. 在 Comate 对话框里发送：

   > 请帮我安装这个插件，检查本机环境是否兼容，然后用项目自带的启动脚本打开增强版。

增强功能只在新打开的窗口中生效。下次使用时，双击 `scripts` 文件夹里的 `omc.command` 即可。

## 功能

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
npm run verify          # 构建或复用本地 Agent 副本，运行集成验证
npm run version:check   # 核对 package.json 和 plugin.json 的版本
npm run package         # 生成 dist/oh-my-comate-<版本号>.zip
```

发布时，用 `npm run version:set -- 0.2.0` 同步两个清单的版本号（以 `0.2.0` 为例）。提交两个清单后，给该提交打上 `v0.2.0` 标签并推送标签。GitHub Actions 会核对版本、运行测试、打包并将 ZIP 上传到 GitHub Release。
