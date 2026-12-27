# 技能管家 · Skill Butler for DSH

[![CI](https://github.com/Aragami0917/dsh-skill-butler/actions/workflows/ci.yml/badge.svg)](https://github.com/Aragami0917/dsh-skill-butler/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-f58a4b.svg)](LICENSE)

> **English summary:** Skill Butler is a local-first DeepSeek Harness sidebar bundle that discovers the skills installed in `~/.dsh/skills`, checks their GitHub remotes, and updates code with verified, resumable delta transfers. It has no third-party runtime dependencies. Tested on Windows 11 with DSH `0.3.0-rc.5` and `0.4.0-rc.1`; other platforms have not been end-to-end verified. Updates keep no historical backups and cannot be rolled back after completion.

![技能管家界面预览](assets/preview.webp)

## 功能

- **原生侧边栏面板**：在 DeepSeek Harness 左侧栏直接查看技能库存、更新、运行环境和实时任务日志。
- **自动发现，无需登记**：部署到 `~/.dsh/skills` 的新技能会自动出现在面板；删除目录后也会自动从清单移除。
- **检查与更新分开**：单卡检查只检查该技能；一键检查以最多 6 路并发查看全部；一键更新直接复用近期仍有效的检查结果，只处理已确认可更新的技能，全部最新时按钮自动收起。
- **GitHub 上游跟踪**：识别常见 HTTPS、SSH、`git@github.com:owner/repo.git` 等 `origin` 地址。
- **可恢复的增量下载**：按文件差异传输、256 KiB 分片、受控并发连接、校验后缓存 blob，重新执行时复用已完成部分。CDN 瞬时限流会自动冷却重试；官方 API 配额或权限不可用时熔断该线路，不拖累其他下载通道。
- **受控的运行环境同步**：对可选的本地配方支持 `pip install -r`、`npm ci` 和 Bun 包安装；自动发现的未知依赖不会被擅自安装。
- **本地、可取消**：不依赖云端服务保存状态；关闭页面前可取消任务，所有更新流程都在本机执行。

## 兼容性

| 项目 | 状态 |
| --- | --- |
| DSH | 声明 `^0.3.0-rc.5 \|\| ^0.4.0-rc.1`；在 `0.3.0-rc.5` 与 `0.4.0-rc.1` 上完成实机验证 |
| Node.js | 要求 `>=20.11`，无第三方运行时依赖 |
| 已实机验证系统 | Windows 11 x64（Python 3.12、Git、选择性使用 Bun） |
| 未完成端到端验证 | macOS、Linux；CI 在 Windows 与 Ubuntu 的 Node 20/22 上运行测试 |

技能本身的安装、模型调用和图像生成能力由对应上游决定，不属于本插件的能力承诺。更新成功后通常需要开启相关技能的新对话，才能让新版本完整生效。

## 安装

仓库本身就是可加载的 DSH bundle，无需构建，也没有 `postinstall` 脚本。

1. 从 [Releases](https://github.com/Aragami0917/dsh-skill-butler/releases) 下载 `dsh-skill-butler-1.3.2.tgz`，或在本地克隆：

   ```powershell
   git clone https://github.com/Aragami0917/dsh-skill-butler.git
   ```

2. 在 DSH 的插件管理入口选择本地插件／bundle 安装，指向仓库目录或下载的 `.tgz`，然后启用 **技能管家**。没有构建步骤，启用后即可加载；只有检查或更新远端技能时才会访问 GitHub。
3. 点击左侧栏的 **技能管家**。第一次打开只读取本机技能目录，不改写任何技能文件。

升级包不携带任何特定作者的技能或仓库配置；新用户只看到自己实际安装的技能。

## 使用

- **检查更新**：读取受管技能的上游分支并区分最新、可更新、仅本地、外部依赖未代管和检查失败。
- **一键更新**：仅当确有可更新技能时出现。五分钟内刚检查得到的可更新项直接复用远端提交与分支信息；检查结果过期、来自旧版状态或信息不完整时，会先自动重查再更新。完整的「检查更新」始终重新访问上游。
- **立即更新**：更新单张卡片；不会顺带刷新其他技能。
- **取消任务**：停止当前检查或更新。已经下载并通过校验的 blob 会保留供下次恢复。

### 自动发现的边界

| 本机技能 | 面板行为 |
| --- | --- |
| 无 Git 上游 | 标记“仅本地”，展示基本信息；不检查更新，也不修改文件 |
| 有 GitHub `origin` 且无依赖清单 | 跟踪源码提交、检查和更新，保留未跟踪文件与本地已装环境 |
| 有 GitHub `origin` 和 `package.json`、`requirements.txt`、`pyproject.toml` 或 `environment.yml` | 只跟踪源码；声明“外部依赖未代管”，不会安装或升级其依赖 |
| 隐藏目录、符号链接／联接点或无效路径 | 忽略，避免越界写入 |

这里的“自动发现”不等于自动信任执行。插件只读取 `SKILL.md` 和 `.git/config` 中的上游地址；不会为了盘点而运行技能代码。

## 更新机制

1. 固定数量的工作单元并发查询上游 tip，结果和日志仍按技能顺序整理；轻量 Git 引用查询慢或失败时回退到 GitHub Commits API，并在面板中如实报告失败或回退。若匿名 API 也被限流、直连 Git 同时不可用，部分克隆会沿用同一仓库同一分支上次已核实并记录的远端提交继续更新，不会借用其他仓库的记录，也不会伪造版本；实际内容仍按该提交的 Git 树逐文件校验。普通完整克隆若已在该提交上，不再多跑一次 `git fetch`；部分克隆（partial clone）直接以远端 advertised tip 判断变更，不在缺少对象的仓库上执行会触发懒加载的 `git rev-list`。
2. 无本地转换的普通 Git 技能按文件级差异传输，按内容哈希复用缓存、分片续传并验证每个 blob。源站慢时自动切换 CDN／代理镜像，同一任务中会优先选择已成功交付文件的线路、降低失败线路的优先级。并发保持温和；CDN 偶发限流时短暂冷却并重试，官方 API 返回额度或权限错误后立即停止使用该线路。小型整文件可走 GitHub Contents API，大型多分片文件在分片通道失败时可走 GitHub Git Blob API 整文件回退。只有通过官方 Git blob SHA 校验的内容才算传输成功，镜像或回退响应都不能绕过校验，只有校验通过的文件才会写入缓存和技能目录。最后的完整归档回退保留 12 分钟，以容纳慢速但持续传输的大仓库。
3. 在隔离暂存目录组装新版本，并执行配方声明的依赖同步。依赖准备失败不会覆盖当前可用版本。
4. 启用新版本时，旧目录只作为**短暂的交换保护**保留；切换失败立即还原。成功后旧临时副本和任务目录立即删除，**不保存历史备份，也不提供回滚入口**。正常完成更新后不能恢复到旧版本。

`npm test` 包含 12 个隔离的引擎集成场景及公共默认值、发现、增量传输测试，使用临时仓库、模拟 GitHub 与本地 HTTP 服务，不访问真实技能。关键覆盖：GitHub 地址解析、自动发现和删除、仅本地/外部依赖保护、真实 Git 与增量更新流程、并发检查的有界性与结果排序、复用和过期检查、分片续传与完整性、线路自适应选择、API 403 熔断与 CDN 限流冷却重试、远端引用查询中断时按仓库隔离复用已核实版本、无备份切换、切换失败还原、本机令牌校验和旧版状态迁移。

```powershell
npm test
```

GitHub Actions 在 Windows 与 Ubuntu 上使用 Node 20 和 22 执行相同测试。欢迎通过 Issue 报告问题或提交 Pull Request；提交前请确保没有真实凭据、个人路径或用户技能内容。

## 可选：本地精选配方

默认包故意不内置任何特定技能。`~/.dsh/skill-butler/registry.json` 可用于进阶场景，例如为团队固定的技能目录指定中文名称、运行环境或部署时路径兼容转换。这是机器本地配置，不含在 npm 包或 Release 内，也不是运行所必需。

`examples/ppt-skills.registry.json` 是一份针对下列公开仓库所安装技能的示例，仅适用于对应目录结构与名称：`hugohe3/ppt-master`、`chuspeeism/dashi-ppt-skill`、`op7418/guizang-ppt-skill`、`JimLiu/baoyu-skills`、`GordenSun/GordenSuperPPTSkills`、`alchaincyf/huashu-design`。其他技能请优先依赖自动发现。

```powershell
New-Item -ItemType Directory -Force "$HOME\.dsh\skill-butler" | Out-Null
Copy-Item examples\ppt-skills.registry.json "$HOME\.dsh\skill-butler\registry.json"
```

配方格式错误会被忽略并回退到自动发现，不会阻止插件加载。配方中的命令会在本机执行，只应启用你审阅并信任的配方。

## 数据、隐私与安全

- 状态保存在 `~/.dsh/skill-butler`；暂存与已校验的未完成下载也在这里。不会读取对话历史，不会把本地技能文件上传到上游，也不需要 GitHub 登录、PAT 或 API Key。
- 安装、更新或同步依赖时会启动本机 Git、Node/npm、Python/pip 等工具，并使用该工具原有凭据访问公开仓库。插件不保存这些凭据。
- 克隆的私有仓库是否可访问取决于 Git 凭据；建议只管理可信的公开技能或你在本机已有访问权的仓库。
- HTTP API 只监听并使用 DSH 所在的本机回环地址，写操作还需要每次启动随机生成的令牌、同源检查、请求体大小限制和恒定时间比较；状态读取也拒绝非回环 Host 与跨站请求。
- 面板的下载加速会按需访问 GitHub、`cdn.jsdelivr.net` 与 `gh-proxy.com` 只读镜像；不需要手动开启 VPN。镜像下载内容必须通过官方 Git blob 哈希校验。仓库的私有性或敏感性需要你自行评估。
- 本项目不提供供应链或上游代码的安全审计保证，也不替代你检查将运行的技能与依赖。

如发现安全问题，请通过仓库的 Issues 或 GitHub 的私密漏洞报告渠道联系维护者，不要在公开 Issue 中放入令牌或私有仓库内容。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | DSH Host 入口、回环路由与写请求令牌保护 |
| `client.js` | 左侧栏入口和原生风格管理面板 |
| `engine.js` | 技能盘点、检查、更新、依赖同步与任务日志 |
| `discovery.js` | 技能元数据、GitHub 地址解析与卡片展示信息 |
| `transfer.js` | Git tree 清单、增量范围、分片下载、镜像校验与恢复 |
| `registry.js` | 默认空清单及可选的本地配方加载器 |
| `cordis.patch.yml` | DSH bundle 声明 |

## License

[MIT](LICENSE) © 2026 Aragami0917
