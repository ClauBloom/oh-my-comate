# Skill 调用

[统一构建入口](../scripts/omc.command) 先在本机生成 Read 64 KiB 副本，再把本模块接入副本的 Comate V12 SDK。两者修改了同一份工具声明，安装脚本会核对前一步的文件摘要。只复制本目录到插件的 `skills/` 下无法启用这些功能。

## 从用户提问到 Skill 正文

1. SDK 按工作区、插件信任、启用条件和当前 Agent 的可见性筛选技能。会话里由文件路径触发的嵌套技能保持隔离。
2. [recommend.mjs](recommend.mjs) 从当前请求的文本中提取问题，过滤 IDE 补充的上下文。排序器仅索引名称、描述和可用标签，在本地按加权 BM25 匹配，直接点名优先。
3. 每次按匹配度降序返回 0～3 条，按名称去重，同分保留输入顺序。普通候选的阈值取最高分的 37% 和最低分中较大者。少于 30 个候选时最低分为 4，否则为 11。没有匹配就省略整个推荐目录。每条简介最长 180 个字符。
4. 模型可以用 `Skill({"query":"JUnit 单元测试"})` 搜索最多三条简介，也可以用 `Skill({"name":"java-unit-test"})` 加载已知的可用技能。两种参数分开使用。推荐不触发执行，未被自动推荐的可用技能仍可按名称加载。示例名称取决于本机已安装的技能。

排序不调用额外的模型。它依赖技能简介和查询用词，可能误报或遗漏。模型已经见过的历史工具返回仍保留在原对话中。

## 文件变化和缓存

| 入口 | 职责 |
| --- | --- |
| [install.mjs](install.mjs) | 修改独立副本中的目录提供器、工具参数和调用入口。 |
| [skill-metadata-cache.js](skill-metadata-cache.js) · [apply-cache.mjs](apply-cache.mjs) | 首次读取并解析元数据，文件变化时重新解析。调用技能时重新检查可用性并读取正文。 |
| [skill-watch.js](skill-watch.js) · [apply-watch.mjs](apply-watch.mjs) | 在同一进程内按用户目录、工作区和技能来源复用目录。增删改和重命名使快照过期，下一次使用时重新发现，检索字段改变后重建排序索引。 |
| [apply-hooks.mjs](apply-hooks.mjs) | 文件写入和删除成功后按路径通知。可能写入的 Shell 命令结束后使所有工作区快照失效。 |

用户新提问时会检查已知文件的状态，覆盖空目录首次补入文件和编辑器原子替换。工具续轮检查访问权限并依赖变更事件，外部编辑有短暂通知延迟。监听失败时退回实时扫描。快照超过 30 秒后在下次查询时重新校准。最多保留 8 个范围，空闲 5 分钟后释放监听。

设置 `COMATE_SKILL_WATCH=0` 可以单独停用目录快照，设置 `COMATE_SKILL_METADATA_CACHE=0` 可以同时停用元数据和目录缓存。请在启动 Agent 前设置环境变量。

## 测试与测量

在仓库根目录运行 `npm test` 即可测试排序和缓存。安装匹配的 iDev 后可用 `npm run verify` 验证 SDK 集成，`npm run verify:events` 需要本机允许文件监听。后者在临时目录中核对跨会话共享、50 次查询的重复枚举次数、事件到达、插件信任和嵌套隔离。

可以用下面的命令比较 Read 分页版与组合版的本地目录处理耗时。第一次执行会生成两个独立的副本，已构建 Read 版时跳过第一行。

```bash
bash tools/read/build.sh
npm run build
sdk=agent/node_modules/@comate/agent-sdk/dist
node skill-invocation/benchmark.mjs ".local/read48/$sdk" ".local/omc/$sdk" "$PWD"
```

测试仅在本机查询可见技能，输出中含匹配到的技能名称。比较两个均支持推荐的版本时可追加 `--same-ranking` 检查文本和排序一致性。目录处理时间只占端到端任务的一部分，不能直接换算成模型响应时间。
