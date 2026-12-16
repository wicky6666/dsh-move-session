# dsh-move-session

[English](README.md) | 中文 | [![npm](https://img.shields.io/npm/v/dsh-move-session)](https://www.npmjs.com/package/dsh-move-session)

在 DSH 左侧会话栏里右键一个会话，把它连同全部对话记录搬到另一个目录。

右键会话行（或点行尾的 `…` 菜单），选 **移动到其他目录…**，挑一个文件夹并确认：日志、持久化的工作目录、投影缓存、工作区归属会一起迁移。**改写之前一定会先做完整备份**，中途失败会自动回滚。

![会话行菜单里的移动入口](assets/screenshot-menu.png)

![目录选择对话框](assets/screenshot-dialog.png)

## 安装

从 npm 安装：

```sh
dsh plugin --profile web add dsh-move-session
```

从本仓库安装：

```sh
dsh plugin --profile web add github:wicky6666/dsh-move-session
```

或安装挂在 Release 上的预构建包：

```sh
dsh plugin --profile web add https://github.com/wicky6666/dsh-move-session/releases/download/v0.1.2/dsh-move-session-0.1.2.tgz
```

装完重启提供 Web UI 的那个 DSH 宿主。也可以在应用里打开 **插件 → 添加插件**，输入 `dsh-move-session`（或 `github:wicky6666/dsh-move-session`）安装。

本包没有构建步骤、安装脚本或原生模块；npm 包与仓库里的文件完全一致。

## 环境要求

- DSH `>=0.2.2-rc.5 <0.3.0`（通过 `engines.dsh` 声明）。
- 带工作区侧栏的 Web 或 Desktop profile（菜单项由客户端插件注册）。
- 会话由 DSH 自带的 JSONL 持久化后端存放——日志改写按它的 zstd/明文两代格式实现。
- 带 zstd 支持的 Node.js（Node 22.15+ 或 23.8+）；DSH 自己的会话存储也需要它。

## 用法

1. 在左侧会话栏右键一个会话。原生菜单会打开；**移动到其他目录…** 位于「复制 Session ID」和「多选」之间。
2. 弹出的小窗口从会话当前目录开始。用路径左侧的箭头（上一级）或文件夹行导航；以 `.` 开头的隐藏目录会被跳过，列表更清爽。
3. 目标目录等于当前目录、或正在读取目录时，主按钮会禁用。
4. 点 **移动到此目录**。对话框关闭并弹出提示，侧栏里该会话会直接出现在目标工作区——不需要刷新页面。

会话行 `…` 菜单里的入口与此完全等价。

## 到底搬了什么

假设会话原来存放在 `~/.dsh/sessions/--<旧目录编码>--/<会话 id>/`：

1. **日志目录**被重命名到目标路径的项目目录（`--<新目录编码>--`）。目标项目目录不存在会创建；旧项目目录变空会被删除。
2. **持久化头**（`cwd`）原子改写：解出第一帧 zstd、修补头部记录、重新压缩、写入临时文件、fsync 后 rename 覆盖日志。返回前会校验记录数与新头。
3. **投影缓存**通过存储域的内存表更新（与所有缓存读取共用同一份状态），因此侧栏仍保留会话标题、时间和工作目录，不会掉成「未命名」。
4. **工作区归属**用注册表的公开 `detachSession` / `attachSession` 迁移：从旧工作区摘除，挂到目标目录对应的工作区；目标工作区不存在会自动创建。

会话仍是同一个会话：同一个 id、同一段历史、同一个标题。

## 安全设计

- **先备份**：每次移动前把整个会话目录复制到 `~/.dsh/.dsh-move-session-backup/<时间戳>-<pid>/`。
- **失败回滚**：目录已搬走之后的任何一步失败（改头、改缓存、挂工作区），都会把头部改回、目录搬回、旧工作区重新挂上，再返回错误。
- **重复检测**：同一个会话 id 出现在多个项目目录时，直接拒绝并说明原因，不猜哪份是真的。
- **原子写入**：头部和缓存都走临时文件 + fsync + rename，失败会清掉 `.tmp-*`。
- **既不会并发**：同一会话的两次移动请求会串行执行，双击不会交错两次 rename。
- **只绑 loopback**：Host 路由拒绝非本机来源、异常 `Host`、跨源请求；浏览器侧只调用同源地址。

除了「变空的旧项目目录」和「已经备份过的源目录」，不会删除任何东西；备份也不会自动清理。

## 安全说明

两个 Host 路由会先向宿主的 `connection` 服务申请准入：DSH 的 Host/Origin 围栏与浏览器登录 Cookie 会先拦住每个请求，未认证调用得到 `401`；在此之上路由仍只绑 loopback，并拒绝异常 `Host` 与跨源 `Origin`。没有该服务的组合回落到仅 loopback 的围栏。

插件不发起任何网络请求、不上报遥测，只写 `~/.dsh` 下的内容（会话存储与自己的备份目录）。

## 测试

```sh
npm test
```

用 `node:test` 覆盖：可读项目键（含"有损碰撞"这一预期行为）、头部单帧改写、头部被改动与首帧格式异常时的拒绝。CI（`.github/workflows/test.yml`）在每次 push / PR 时跑同样的测试，外加对两半代码的 `node --check`。

## 限制

- **正在跑回合**的会话拒绝移动——先停止。
- **当前窗口正打开**的会话拒绝移动——先切到别的会话。其它窗口不做检查；在那里打开的会话会在搬移期间被 detach，需要重新打开才会继续更新。
- **没有记录工作目录**的会话不处理。
- 后台任务不会被停止；如果它恰好在搬移时写入，会话仍会移动，但该任务的产物可能落在旧工作区。
- 路径编码沿用 DSH 的可读项目键，这是有损的：两个目录的键相同时会共用一个项目目录。在它们之间移动只改头部与工作区，不动磁盘上的文件夹。
- 仅在 Linux 上实测。改写依赖 Node 22+ 的 zstd 支持；Windows 盘符路径按同一规则编码，但未实测。

## 常见问题

| 提示 | 含义 / 处理 |
|---|---|
| `The session is running; stop it before moving`（该会话正在运行…） | 有回合在跑。停止或等它结束再试。 |
| `This session is open in this window; switch away before moving it`（当前窗口正打开…） | 要移的就是屏幕上这个会话。切到别的会话再移。 |
| `The target is the session's current directory`（目标就是当前目录） | 换一个目录；这种情况主按钮本来也是禁用的。 |
| `This session appears in more than one folder (duplicate logs)`（同一会话出现在多个目录） | 同一个 id 在多个项目目录里（通常是手工复制或残留软链）。先删掉多余那份；插件不会替你猜。 |
| `The target folder already holds a session directory with this id`（目标已有同名会话目录） | 目标项目目录里已存在该会话的目录。改名或删除后再试。 |
| `The session log failed validation; the move was stopped`（日志校验失败） | 日志无法解码或记录数变化。原日志未被破坏；备份在 `~/.dsh/.dsh-move-session-backup/`。 |
| `A filesystem operation failed (a file may be busy)`（文件系统操作失败） | rename/复制被拒（权限、占用、磁盘满）。释放占用后重试。 |

出错时会话保持原位，对话框保留错误信息，换目录后可直接重试。

## 备份与恢复

备份位于 `~/.dsh/.dsh-move-session-backup/<时间戳>-<pid>/<会话 id>/`，包含完整的会话目录（日志，以及存在时的 `session.lock`）。

手工恢复：

```sh
# 先停掉 DSH 宿主
cp -a ~/.dsh/.dsh-move-session-backup/<时间戳>/<会话 id> \
      ~/.dsh/sessions/--<当前目录编码>--/
```

备份里的头部记录的是会话**搬离时**的目录，所以复制回去的项目目录最好与头部一致；若确实要换目录，请按插件的方式改写头部。

备份目录可以随时手动删除，没有别的东西会读它。

## 兼容性

- 实测宿主为 DSH `0.2.2-rc.5`。插件使用工作区注册表的公开 `detachSession` / `attachSession`、持久化的 `list()` 快照契约，以及会话在 live 状态下的 `flush`/`detach`；投影缓存通过存储域表读写。
- 应用内显示的名称/描述来自 `locale/*.json`，详情页是 `docs/DETAIL.md`。
- 无构建步骤、无安装脚本、无原生模块。

## 卸载

```sh
dsh plugin --profile web remove dsh-move-session
```

或在 **插件** 页移除该 bundle。已经移动过的会话留在原处——插件只改变它们的位置，不修改内容。

## 开发

```sh
node --check src/index.js && node --check src/client.js
```

Host 侧是普通 Cordis 插件（`export function apply(ctx)`），注册两个仅限 loopback 的 JSON 路由；浏览器侧是标准客户端 bundle：注册一个 `sidebar.workspaces.session.menu.item` 贡献（侧栏 `…` 菜单与右键菜单共用），以及两个 `shell.overlay` 座位（对话框与 toast）。

## 许可证

MIT © 2026 wicky6666
