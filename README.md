# VitePress-Butterfly

基于 VitePress + Element Plus 的卡片风博客主题，配套一个 Obsidian 插件，让写博客只需要一个 Vault 和一个 PAT。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `.vitepress/` | 主题源码：样式、组件、数据加载 |
| `plugin/` | Obsidian 插件源码，控制台的全部逻辑 |
| `template/` | 新 Vault 的初始内容：站点配置、示例文章、静态资源 |

## 安装插件

从 [Releases](https://github.com/57Darling02/VitePress_butterfly/releases/latest) 下载 `vitepress-butterfly-vX.Y.Z.zip`，解压到：

```text
<Vault>/.obsidian/plugins/
```

确认目录形如 `.obsidian/plugins/vitepress-butterfly/main.js`，然后：

```text
设置 → 第三方插件 → 关闭受限模式 → 启用 VitePress Butterfly
Ctrl+P → 打开博客控制台
```

## 从零建站

控制台按顺序引导，每一步都会先检测再让你确认：

```text
① 连接 GitHub          填 classic PAT（勾选 repo + workflow）
② 安装 Git 引擎        内置 Obsidian Git，自动安装并启用
③ 初始化博客环境        拉取模板、对齐链接设置、初始化 Git 仓库
④ 初始化云端仓库        创建私密仓库并上传当前 Vault
⑤ 初始化博客仓库        创建公开壳仓库，写入部署工作流
⑥ 建立连接             写入互相指向的变量，启用 Actions 与 Pages，触发构建
```

完成后状态卡片只剩一行行已就绪的事实，日常写作 → 「打开 Git 面板」提交推送即可自动上线。

### 双仓库模型

```text
云端仓库（私密）＝ Markdown、图片、site_config.yml，日常只维护这里
博客仓库（公开）＝ 一个 deploy.yml，钉定主题版本，负责构建与 GitHub Pages
```

两个仓库通过 Actions secrets 互相指向：

| 仓库 | secrets |
|---|---|
| 云端仓库 | `BLOG_REPO`、`PAT` |
| 博客仓库 | `WIKI_URL`、`PAT`（可选 `VERCEL_*`） |

内容推送后，`trigger.yml` 通知博客仓库重建；构建时拉取云端仓库的最新内容。

## 更新

控制台的状态卡片菜单里有两个独立动作：

```text
更新插件        只替换插件运行时，不影响站点
更新博客主题     只改写博客壳的 deploy.yml，钉定到最新主题版本
```

两者互不干扰。Vault 内容模板只在初始化时使用，之后不再自动更新。

## 内容约定

站点配置读取 Vault 根目录的 `site_config.yml`；本仓库的 `site_config.example.yml` 只是参考。

### 文章

```md
---
title: Hello World
date: 2026-01-01
author: Me
cover: ./cover.webp
layout: doc
---

# Hello World
```

- `layout: doc`：进入首页文章流、标签与目录筛选
- `layout: page`：独立页面，不显示日期、目录与评论
- `cover` 支持文章相对路径、`public/` 根路径和 `https://` 外链

### 独立页面

```md
---
title: 友链
layout: page
---

<script setup>
import FriendLinkPage from './FriendLinkPage.vue'
</script>

<FriendLinkPage />
```

导航入口在 `site_config.yml` 的 `menuItems` 中配置；图标支持 Lucide 名称与 `fa-*` Font Awesome 类名。

### 可选：Vercel

在控制台的「建立连接」中填写 Token、Org ID、Project ID 三项即会写入 `VERCEL_*`；留空则只部署 GitHub Pages。

## 本地开发

主题：

```bash
pnpm install
pnpm dev          # 同步 posts/ 后启动 VitePress
pnpm docs:build
```

需要拉取私密内容时，在根目录创建不会提交的 `.env.local`：

```text
WIKI_URL=https://github.com/yourname/your-private-wiki.git
PAT=ghp_xxx
```

插件：

```bash
cd plugin
pnpm install
pnpm build        # tsc --noEmit + esbuild → main.js
bash scripts/deploy-to-test.sh          # 构建并复制到测试 Vault
```

## 发版

```bash
# 1. 修改 plugin/manifest.json 与 plugin/package.json 的版本号
# 2. 提交后打 tag，tag 必须与版本号一致
git tag vX.Y.Z
git push origin main --tags
```

CI 会校验 tag 与 `plugin/manifest.json` 的 `version`，然后构建并发布：

```text
vitepress-butterfly-vX.Y.Z.zip    手动安装用（解压到 .obsidian/plugins/）
main.js  manifest.json  styles.css  插件自更新与 BRAT 用
```

## License

[MIT](https://opensource.org/licenses/MIT) © 2024-present 57Darling02
