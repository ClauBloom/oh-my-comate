# 工具实现

每个原生工具的适配逻辑、测试和独立构建说明放在自己的子目录。

| 工具 | 说明 |
| --- | --- |
| [Read](read/) | 限制单次文本返回为 64 KiB，附带行号、长行列号和续读参数。 |
| [Bash](bash/) | 拒绝固定 sleep 前缀，支持 `timeout_ms` 终止进程组和 `WaitTask` 等待后台命令。 |
| [原子写](atomic-write/) | 文件写入改为同目录临时文件 + `fsync` + `rename` 原子替换，覆盖 Edit、Write 和 ApplyPatch。 |

要同时启用 Skill 推荐，请从仓库根目录执行 `npm start`。现有的 Comate 插件组件和内置权限体系继续由 iDev 管理。
