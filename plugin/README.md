# VitePress Butterfly

在任意 Obsidian 仓库里安装本插件，配一个 GitHub PAT，就能把整个 Vault 备份到私有仓库、并发布成 VitePress 博客。

```text
Obsidian Vault ──push──> 私有仓库（内容）──dispatch──> 公开仓库（壳）──> VitePress 站点
```

插件不构建网站。构建由公开博客仓库里的一个 GitHub Actions 工作流完成，主题版本钉定在某个 commit 上。

## 安装

**手动**：把 `main.js`、`manifest.json`、`styles.css` 放进

```text
<你的 Vault>/.obsidian/plugins/vitepress-butterfly/
```

然后在 `设置 → 第三方插件` 中启用 **VitePress Butterfly** 与 **Obsidian Git**。

### 打开控制台

- 点击左侧功能区的 🚀 图标（悬停可看到当前状态与「打开控制台」）
- 或 `Ctrl+P` → 搜索「打开博客控制台」

功能区被隐藏时（`设置 → 外观 → 显示功能区`，或 `Ctrl+P → 切换功能区`），命令面板永远是可用的入口。

## 使用

1. 打开控制台
2. 点「连接 GitHub」，填入 PAT（classic，勾选 `repo` 与 `workflow`），点「检测连通性」
3. 确认两个仓库名，点「开始配置」
4. 首次部署 1–3 分钟后完成；之后写作 → 「提交并推送」即自动上线

仓库名可以留空：云端仓库名会从已有的 Git 远程自动识别，博客仓库名默认是 `<用户名>.github.io`。

## 设计

### 探测即真相

控制台不保存「进行到第几步」。每次打开都重新探测：

| 探测项 | 来源 |
|---|---|
| PAT 是否有效 | `GET /user` |
| 本地是否有 Git 仓库与提交 | obsidian-git |
| 云端仓库是否存在、是否为空、与本地是否一致 | `GET /repos/…`、`GET /git/ref/heads/main` |
| Actions 变量是否写过 | `GET /actions/secrets`（只读名称） |
| 博客壳是否存在、钉在哪个主题版本 | `GET /contents/…/deploy.yml` |
| Pages 是否指向 Actions | `GET /pages` |

由这些结果推导出**唯一的下一个动作**：

```text
verify-pat → choose-cloud → init-cloud / push-cloud / pull-cloud / configure-cloud
           → init-blog / configure-blog → ready
```

好处是结构性的：

- 网络中断后不需要「继续上次的步骤」，重新点击即可；探测永远从真相出发
- 用户在 GitHub 网页上手动改了仓库，下次打开就能发现
- 没有进度记录，就没有进度记录损坏

### 收敛式初始化

初始化不是固定步骤的向导，而是一个循环：探测 → 执行唯一缺失的动作 → 再探测，直到 `ready`。每轮必须推进，否则立即报错而不是无限重试。

### 两个仓库的角色

| 仓库 | 可见性 | 内容 |
|---|---|---|
| 云端仓库 | 私密 | 整个 Vault：笔记、附件、`site_config.yml`、`public/` |
| 博客仓库 | 公开 | 只有一个 `.github/workflows/deploy.yml`，钉定主题 commit |

博客仓库是「纯壳」，所以更新主题 = 改一行 ref，不涉及内容合并，也不会覆盖任何用户内容。

### Obsidian 配置

VitePress 只认标准 Markdown 链接，而 Obsidian 默认写 `[[wiki 链接]]`。初始化时会自动对齐 `.obsidian/app.json`（保留其余字段）：

```jsonc
{
  "useMarkdownLinks": true,
  "newLinkFormat": "relative",
  "alwaysUpdateLinks": true,
  "attachmentFolderPath": "./附件",
  "showUnsupportedFiles": true
}
```

改动需要重启 Obsidian 生效。已有笔记中的 wiki 链接不会自动转换。

## 安全

- PAT 只存在于本机 `data.json` 与 GitHub 加密 secrets 中，`.gitignore` 必须排除 `data.json`
- 建议使用专用 PAT，泄露后可在 GitHub 吊销
- 插件从不删除仓库；删除请在 GitHub 网页操作

## 开发

```bash
pnpm install
pnpm build                 # tsc --noEmit + esbuild → main.js

# 安装到测试 Vault（只复制 main.js / manifest.json / styles.css）
VPB_TEST_VAULT=/mnt/d/WorkSpace/test pnpm deploy:test

# 重置测试 Vault：删掉除 .obsidian/plugins 外的一切
VPB_TEST_VAULT=/mnt/d/WorkSpace/test bash scripts/reset-test-vault.sh
```

源码结构与职责：

```text
src/
├── main.ts                   插件入口与命令
├── settings.ts               持久化设置（只存输入与显示缓存）
├── services/
│   ├── vault-state.ts        探测 + 状态机（decideNext）
│   ├── console.ts            收敛循环（initialize）
│   ├── cloud.ts              云端仓库动作（创建/推送/拉取/变量）
│   ├── blog.ts               博客壳动作（创建/对齐/变量/Pages）
│   ├── blog-workflow.ts      壳工作流模板
│   ├── vault-config.ts       .obsidian/app.json 对齐
│   ├── deployment.ts         部署轮询
│   ├── github.ts             REST 客户端
│   ├── vault-git.ts          obsidian-git 适配层
│   ├── template.ts           site_config.yml / public / trigger.yml
│   └── site-config.ts        站点配置读写
├── ui/
│   ├── ConsoleView.ts        面板容器
│   ├── OverviewSection.ts    状态卡 + 写作 + Git 同步 + 概览
│   ├── SetupModal.ts         PAT 与仓库名
│   ├── SiteConfigModal.ts    站点配置表单
│   └── NewArticleModal.ts    新建文章
└── utils/
    ├── repo.ts               仓库名与 URL 工具
    └── secret.ts             secrets 加密
```

改一处状态就够：新增一种「缺失」只需扩展 `vault-state.ts` 的探测与 `decideNext`，UI 会自动出现对应按钮。
