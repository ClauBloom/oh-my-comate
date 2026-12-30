# 原子写

为 Node 文件环境补上原子替换：Edit、Write、ApplyPatch 等通过 `writeComateFile` 写入的文件先写到目标目录下的随机临时文件，`fsync` 后用 `rename` 覆盖目标，再尽力 `fsync` 父目录。

## 行为

- **临时文件 + rename**　读取方打开目标路径时只会看到完整旧文件或完整新文件，不会看到截断或写入中的内容；Ext4、APFS 等文件系统上的 `rename` 是原子替换。
- **权限与符号链接**　替换已有文件时保留原文件的权限位（`mode & 0o777`）；目标是符号链接时解析到最终目标再替换，链接本身保持不变并继续指向新目标。
- **失败安全**　写入前检查目标写权限；取消、`fsync`/`rename` 失败时清理临时文件，旧文件保持不变。临时文件与目标在同一目录，保证 rename 不跨设备；崩溃时可能留下 `.omc-atomic-*` 临时文件，但不会破坏旧文件。
- **保留原语义**　目录会自动递归创建；相对路径、`~`、`file://` 解析与原有 `NodeExecutionEnv` 一致；目录目标和只读文件仍返回 `is_directory` / `permission_denied`，不支持的非常规文件回退到直接写入。
- **范围**　覆盖所有走 `ComateNodeExecutionEnv.writeFile` 的写入，包括 `edit_file`、`write_file`、`apply_patch`、rewind 和 memory 回滚。`remove` 仍是普通删除。
- **代价**　每次写入多一次临时文件创建、`fsync` 和 rename，文件会更换 inode；依赖 inode 或原地写事件的工具（例如部分 watcher）会看到一次替换。崩溃遗留的临时文件不会被自动清理。

## 本地构建与验证

集成在 [scripts/omc.command](../../scripts/omc.command) 中，在 Bash 安装之后修改独立副本里的 SDK 适配层。

```bash
bash scripts/omc.command check                 # 校验 Read、Skill、Bash 和原子写依赖的源文件
bash scripts/omc.command build                 # 构建包含原子写的副本
bash scripts/omc.command verify                # 运行全部回归
```

`tools/atomic-write/verify.mjs` 直接调用构建副本中的 `ComateNodeExecutionEnv` 校验 inode 替换、旧文件描述符隔离、权限位与符号链接保留、取消后原文件不变和临时文件清理；并通过真实 `createProjectTools` 验证 `Edit`、`Write` 与 `ApplyPatch` 走同一原子替换路径。安装脚本按 SHA-256 校验 `adapters/pi/node-execution-env.js` 的已知版本，拒绝未知版本。
