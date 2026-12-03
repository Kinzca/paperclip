# Developer 工作区与 Paperclip 本机搭建规范

本文档定义在 macOS 上搭建标准化 `$HOME/Developer/` 开发工作区、Paperclip 本机实例、Git 隔离工作树、共享 MCP 工具链以及 **Antigravity + Codex CLI** 协作环境的唯一规范蓝图。

> **给新机器上的 AI Agent**：当你被要求在一台新电脑上初始化工作区时，请先完整阅读本文件，按文末的「新机初始化执行清单」分步规划并执行，所有路径均以当前机器的实际 `$HOME` 为准，严禁硬编码其他机器的用户名。

---

## 1. 工作区目录结构

```text
$HOME/Developer/
├── README.md                     本机工作区说明（可基于本文档生成并补充本机项目入口）
├── Brewfile                      Homebrew 基础命令行与桌面工具清单
├── paperclip/                    Paperclip 本机工作区
│   ├── bin/                      启停、状态与登录脚本入口
│   ├── source/                   Paperclip Git 源码仓库（分支：codex/native-workflow-engine）
│   ├── companies/                各工作室配置与项目主目录
│   │   └── <company-slug>/
│   │       └── project/
│   │           └── <project-slug>/   该公司的项目主目录（独立 Git 仓库）
│   ├── data/                     Paperclip 运行数据、数据库、Wiki 与私有构建依赖
│   │   ├── build-tools/          仅存放 Paperclip 自身构建锁死版本的依赖（如 pnpm）
│   │   └── wiki/                 各公司与项目知识库
│   └── work/                     Paperclip 维护、委派与运维日志
├── project/                      无公司归属的个人项目与独立实验
│   └── <project-slug>/
├── tools/                        跨项目共用的工具链与 MCP（独立版本管理）
│   ├── README.md                 工具归属与入口登记表
│   ├── codegraph/<ver>/          CodeGraph 共享安装（全局软链至 ~/.local/bin/codegraph）
│   ├── godot-mcp/<ver>/          Godot MCP（按需）
│   ├── blender-mcp/<ver>/        Blender MCP（按需）
│   └── android/                  Android 共享工具链（按需：sdk / jdk / gradle）
├── worktrees/                    按“项目 → 任务”分层的 Git 隔离工作副本
│   ├── README.md                 工作树分层与回收规范
│   ├── paperclip/                Paperclip 源码的任务工作树父目录
│   └── <project-slug>/           各业务项目的任务工作树父目录
├── playground/                   旧试验目录（新建个人项目统一放入 project/）
└── archive/                      已完成或暂停的归档项目
```

### 目录命名与归属原则
- 公司项目统一放在 `$HOME/Developer/paperclip/companies/<company-slug>/project/<project-slug>/`；个人项目放在 `$HOME/Developer/project/<project-slug>/`。
- 目录名优先使用简短、含义明确的小写英文与连字符（kebab-case）。
- 每个代码项目独立使用自己的 Git 仓库管理版本；公司配置目录的 `.gitignore` 应忽略旗下 `project/`，避免嵌套仓库污染。
- 同一个项目只保留一个明确主目录，避免长期堆积多个难以辨认的新旧副本。
- `playground/` 与 `archive/` 可能包含有价值的成果，禁止按目录名或时间批量删除。

---

## 2. 项目内部文件放置约定

保留各项目原有的源码与引擎框架结构，按需在项目根目录使用以下两个约定目录：

```text
<project-slug>/
├── ...             正式代码、配置、素材与项目文档
├── work/           临时脚本、调试截图、分析草稿与一次性试验文件
└── outputs/        需要交给用户检查或长期保留的导出成果
```

- AI 主动生成的临时材料优先放入当前项目的 `work/`，不要散落在桌面、下载目录或其他项目中。
- `outputs/` 用于交付物（导出包、截图汇总、报告等）；正式代码与可复用脚本放回正式源码目录。
- 涉及版本控制时，按项目需要忽略 `work/`、依赖缓存和构建产物；严禁将密钥或含敏感信息的配置提交到 Git。

---

## 3. Paperclip 本机绑定与项目登记规则

- Paperclip Git 源码固定位于 `$HOME/Developer/paperclip/source/`，运行数据根目录约定为 `$HOME/Developer/paperclip/data/`。
- 在 Paperclip 中登记项目时，项目主工作目录 `cwd` 必须指向本机所属公司 `project/<project-slug>/` 的绝对路径；仅填写项目名称或远程仓库地址不能替代本机路径绑定。
- 新项目标准接入流程：创建或克隆独立目录 → 在 Paperclip 登记本机绝对路径 `cwd` → 配置 `worktreeParentDir` → 核对任务执行目录。
- 移动项目目录时，同步更新 Paperclip 中的 `cwd`、`worktreeParentDir` 以及相关运行服务配置。

---

## 4. Git 隔离工作树（`worktrees/`）规范

### 分层对应关系

| 仓库类型 | 主工作目录 | 任务副本父目录（`worktreeParentDir`） |
| --- | --- | --- |
| Paperclip 源码 | `$HOME/Developer/paperclip/source/` | `$HOME/Developer/worktrees/paperclip/` |
| 公司项目 | `$HOME/Developer/paperclip/companies/<company-slug>/project/<project-slug>/` | `$HOME/Developer/worktrees/<project-slug>/` |
| 个人项目 | `$HOME/Developer/project/<project-slug>/` | `$HOME/Developer/worktrees/<project-slug>/` |

### 创建、使用与回收
1. 按任务需要创建对应项目的父目录，使用 `git worktree add` 创建 `<task-slug>` 副本与明确分支名。
2. Paperclip 源码任务分支归并到 `codex/native-workflow-engine`；业务项目归并到各自目标主线。
3. 在隔离工作树中操作时，从该工作树目录启动命令与查询（CodeGraph 传该副本的绝对路径），交接时注明主目录、执行目录、分支及归并状态。
4. 回收前先确认任务结束、进程已停止，核对未提交/未跟踪改动与主线合并状态；使用 `git worktree remove` 移除副本，必要时用 `git worktree prune` 清理失效登记，再单独核对是否删除临时分支。

---

## 5. 工具归属与共享工具链（`tools/`）边界

按“谁决定工具版本”划分归属：
- **系统级通用 CLI / 桌面软件**：统一由 **Homebrew**（`Brewfile`）和 **fnm** 管理，不散装独立二进制。
- **跨项目共享、独立版本管理的工具与 MCP**：放入 `$HOME/Developer/tools/<tool>/<version>/`（如 `codegraph/1.6.2/`、`godot-mcp/0.13.0/`、`blender-mcp/2.2.7/`、`android/`），在 `tools/README.md` 登记入口与使用方。
- **Paperclip 私有构建依赖**：`$HOME/Developer/paperclip/data/build-tools/` **仅限存放 Paperclip 自身源码构建锁死版本的依赖（如 `pnpm 9.15.4`）**，严禁放入外部 MCP、Agent CLI 或通用语言 SDK。
- **项目专属依赖**：保留在各项目目录内，沿用项目自己的包管理器与锁文件。

### 基础 `Brewfile` 推荐基线

```ruby
brew "ffmpeg"
brew "fnm"
brew "gh"
brew "git-lfs"
brew "privoxy"
brew "tailscale"
cask "appcleaner"
cask "codex"
```

### Node.js 双版本策略（通过 `fnm` 管理）
- 默认全局版本：Node.js LTS（如 `v26.x`），供常规开发与脚本使用。
- Paperclip 专用版本：Node.js `v24.x`（由 Paperclip 启动入口按项目选用）。
- 终端配置（`~/.zprofile` 与 `~/.zshrc`）统一使用 `Developer workspace: tools` 注释块包裹 Homebrew 与 `fnm` 初始化，便于定位与撤销。

---

## 6. CodeGraph MCP 与 Antigravity + Codex 协作配置

### CodeGraph MCP 接入模板（`~/.gemini/config/mcp_config.json`）
将 `$HOME` 替换为当前机器展开后的实际绝对路径：

```json
{
  "mcpServers": {
    "codegraph": {
      "command": "$HOME/.local/bin/codegraph",
      "args": ["serve", "--mcp"],
      "cwd": "$HOME/Developer/paperclip/source",
      "env": {
        "CODEGRAPH_TELEMETRY": "0"
      }
    }
  }
}
```

- 在每个需要代码索引的项目根目录运行 `codegraph sync`（结构大改或新增脚本挂载后运行 `codegraph index`）生成 `.codegraph/` 索引。
- 查询非默认项目时，调用 `codegraph_explore` 传入对应工作副本的绝对路径 `projectPath`。

### Antigravity + Codex CLI 协作分工
- **Antigravity**：负责需求澄清、只读调研（优先 CodeGraph）、方案设计、编写无歧义任务书，以及独立核验（`git diff`、编译、测试）。
- **Codex CLI（`/opt/homebrew/bin/codex`）**：负责业务代码、脚本、工程配置的实现与批量操作（Paperclip 工作室委派任务按 Paperclip 流水线执行，不额外套壳）。
- **常用 Antigravity 插件**：
  - 官方市场安装：`Chrome DevTools`、`Gemini API`、`Google Drive`；
  - 本地自定义插件（按需从主机 `~/.gemini/config/plugins/` 迁移并清理旧日志）：外观动效、归档对话、工作室技能包等。

---

## 7. 保留、清理与归档原则

| 内容 | 处理原则 |
| --- | --- |
| 源代码、正式素材、需求文档、Git 历史 | 保留并做好备份 |
| 数据库、用户上传文件、密钥与本地配置 | 单独保护，删除前确认用途及恢复办法 |
| 可重建的依赖、构建产物、下载缓存 | 确认无活进程占用且可重建后按需清理 |
| 一次性临时文件 | 确认归属与用途结束后及时清理 |

- 清理前必须核对占用、用途与归属，禁止仅凭文件名或 `cache`/`tmp` 字样批量删除。
- 归档项目时先确认代码与资料已备份，清理可重建缓存后再移入 `$HOME/Developer/archive/`。

---

## 8. 新机初始化执行清单（Bootstrap Checklist）

在新电脑上部署工作区时，按以下顺序逐项推进并验收：

1. **检查与安装基础工具**：确认 Xcode Command Line Tools、Git、Homebrew 已就绪；按 `Brewfile` 安装 `fnm`、`gh`、`git-lfs`、`codex` 等；使用 `fnm` 安装默认 Node LTS 与 Paperclip 专用 Node v24；配置 `~/.zprofile` / `~/.zshrc`。
2. **完成账号登录**：执行 `gh auth login` 登录 GitHub；确认 `codex --version` 可用并完成鉴权。
3. **创建标准目录骨架**：在 `$HOME/Developer/` 下创建 `paperclip/{bin,source,companies,data/wiki,work}`、`project/`、`tools/`、`worktrees/paperclip/`、`archive/`。
4. **安装共享 CodeGraph 并配置 MCP**：在 `$HOME/Developer/tools/codegraph/` 安装 CodeGraph 并软链到 `~/.local/bin/codegraph`；写入 `~/.gemini/config/mcp_config.json`（展开 `$HOME` 绝对路径）。
5. **拉取 Paperclip 源码与业务项目**：
   - 将 Paperclip 源码克隆至 `$HOME/Developer/paperclip/source/`（检出 `codex/native-workflow-engine`）；
   - 按需克隆业务项目至对应 `companies/<company-slug>/project/<project-slug>/` 或 `project/<project-slug>/`，并执行 `codegraph sync`。
6. **导入本机配置与插件（如有迁移包）**：拷入 `paperclip/bin/`、工作室配置、`data/wiki/` 及本地自定义 Antigravity 插件，批量检查并替换任何遗留的旧机器绝对路径为当前 `$HOME`。
7. **最终验收**：
   - `git`、`brew`、`fnm`、`node`、`gh`、`codex`、`codegraph` 命令全部正常；
   - 无残留的旧用户名硬编码路径；
   - 重启 Antigravity 后 `codegraph` MCP 与插件正常加载；
   - 启动 Paperclip 本地服务，确认界面与项目 `cwd` 绑定正常。
