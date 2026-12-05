# 双机工作区规范

## 主机分工

- **Mac 是交互前端。** 在本地编辑代码、操作图形工具和验收成品。精简后的工作区以 `~/Developer/projects/` 和 `~/Developer/tools/` 为两个顶层目录，活跃项目在 `projects/` 下一级直达。现有实例和项目路径在正式迁移前按[现有工作区说明](workspace-standard/README.md)管理。
- **Ubuntu 是无头算力与存储后端。** 构建、渲染、批处理、隔离工作树和长期存储放在数据盘 `/data/Developer/`，使用 `~/Developer → /data/Developer` 软链接。项目源码、构建产物和持久数据分目录管理。

## 四层环境与工具放置

| 层 | 规范 |
| --- | --- |
| 1. 系统基础软件 | Mac 使用 Homebrew（`/opt/homebrew/`），Ubuntu 使用 APT（系统命令通常在 `/usr/bin/`）。 |
| 2. 语言版本 | 双机使用 `fnm`，按仓库的 Node 版本声明选择工具链，按 `packageManager` 固定 pnpm。Ubuntu 使用 `FNM_DIR=/data/Developer/tools/fnm`。 |
| 3. 项目依赖与缓存 | 每机使用一个标准 pnpm store 根目录。Mac 用 `~/Library/pnpm/store`，Ubuntu 用 `/data/Developer/tools/caches/pnpm-store`。依赖按锁文件在对应机器原生安装，Ubuntu 的工作树与 store 放在同一文件系统以支持硬链接。Python 用 `uv` 建项目内 `.venv`，Ubuntu 使用 `UV_CACHE_DIR=/data/Developer/tools/caches/uv`。 |
| 4. 重型工具链 | 在各自的 `Developer/tools/<tool>/` 管理独立工具链与版本，按需安装并在验证结束后清理本次临时文件。 |

迁移历史专用 store 前，先核对启动入口、依赖树和回退版本的实际引用。依赖目录在各机器重建。

## Git 与 SMB 双通道

代码、文档和可共享配置通过各自的 Git 仓库同步。两端使用本机工作副本，Unity 工程和其他源码仓库也在本机打开。凭据、数据库和机器私有环境配置留在各自主机。

成品、大素材与冷归档分别经三个 SMB 共享流转。

| SMB 共享名 | 用途 | 权限 |
| --- | --- | --- |
| `deliverables` | 汇总各项目的 `outputs/`，供审阅和取用成品 | 只读 |
| `dropzone` | 投递待处理的大素材，任务结束后清理本次投递 | 读写 |
| `archive-vault` | 对应 Ubuntu 的 `archive/`，用于已完成或暂停项目的冷归档 | 读写 |

## Paperclip 单主原则

同一时间只指定一台机器运行正式 Paperclip 实例和调度器。当前由 Mac 承担日常运行，Ubuntu 骨架用于同步源码、安装依赖和编译验证，保持 `3100` 空闲。未来切换主机时，先停止旧主的服务和调度器、备份持久数据，再按独立的迁移流程启用新主。

源码同步遵循 [Fork 主线协作约定](../FORK.md#统一主线与跨电脑协作)。Git 提交、实例部署和数据库迁移分别执行和记录。
