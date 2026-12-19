# dsh-session-clean-delete

DeepSeek Harness (DSH) 左侧工作区历史会话**完整彻底删除**插件。

DSH 原生仅提供“归档（Archive）”功能，不会删除磁盘上的会话日志与缓存。本插件原生集成到 DSH 左侧边栏的会话菜单中，确保**内存状态、工作区索引、投影缓存、磁盘日志与子代理会话**一次性清理干净、零残留。

## 功能特性

- **单条会话彻底删除**：在左侧边栏任意会话的 `⋯` 菜单或右键菜单中点击 **「彻底删除会话」**，二次确认后立即清除并实时刷新左侧列表；若正在查看该会话会自动切走。
- **工作区历史会话批量清理**：在左侧任意会话的 `⋯` 菜单中点击 **「批量清理本工作区…」**（DSH 未开放工作区行菜单扩展点，入口放在会话菜单里），可批量勾选删除该工作区会话（含原生隐藏的**已归档会话**），支持「全选非运行中」「仅选已归档」快捷操作。
- **零残留完整清理**：
  1. **内存与文件锁释放**：释放活体会话、Agent 及持久化写入锁（避免 Windows 占用删不掉），并取消投影缓存延迟写回定时器，防止缓存文件在删后被重新写回。
  2. **工作区索引 (`$DSH_HOME/storages/workspace.json`)**：从对应工作区 `sessionIds`、`archivedSessionIds`、`pinnedSessionIds` 及内存索引中彻底移除。
  3. **投影缓存 (`$DSH_HOME/storages/session_projcache/sessions/`)**：同步删除内存域表记录与磁盘上的 `<sessionId>.json`、`<sessionId>.json.bak.*` 备份文件。
  4. **会话日志 (`$DSH_HOME/sessions/`)**：递归删除会话目录及其 `.jsonl.zstd` 日志，项目目录为空时自动回收空目录。
  5. **子代理级联清理（默认开启）**：自动识别并一并清理该会话派生的 Subagent 子会话。
- **运行中安全保护**：默认拒绝删除正在运行中的会话；如需强删，弹窗内可选择 **「强制停止并彻底删除」**。

## 安装方式

### 方式一：通过 npm 安装（推荐）

**Desktop 桌面端：**
```bash
dsh plugin --profile desktop add @mingze26120/dsh-session-clean-delete
```

**Web 端：**
```bash
dsh plugin --profile web add @mingze26120/dsh-session-clean-delete
```

### 方式二：通过 GitHub Releases 安装

```bash
dsh plugin --profile desktop add https://github.com/mingze26120/dsh-session-clean-delete/releases/latest/download/dsh-session-clean-delete.tgz
```

### 方式三：直接通过 GitHub 仓库安装

```bash
dsh plugin --profile desktop add github:mingze26120/dsh-session-clean-delete
```

### 方式四：本地源码链接安装（开发调试）

```bash
dsh plugin --profile desktop add link:/path/to/dsh-session-clean-delete
```

安装完成后重启 DeepSeek Harness 即可生效。

### 卸载

```bash
dsh plugin --profile desktop remove @mingze26120/dsh-session-clean-delete
```

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## 本地验证与测试

```bash
npm run check
npm pack --dry-run
```

## License

[MIT](./LICENSE)
