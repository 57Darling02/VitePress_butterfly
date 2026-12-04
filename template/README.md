# VitePress-Butterfly 内容模板

VitePress Butterfly 博客的**内容仓库**模板：站点配置、静态资源与写作示例。

不含 Obsidian 插件。用 [VitePress Butterfly](https://github.com/57Darling02/VitePress_butterfly) 控制台插件初始化 Vault 时，这些文件会自动写入；也可以按需手动复制。

## 内容

| 路径 | 说明 |
|---|---|
| `site_config.yml` | 站点配置：名称、首页、资料卡、导航、评论、页脚 |
| `public/` | 头像、背景图等静态资源，对应站点根路径 `/xxx.png` |
| `写作示例/` | Markdown 写法与独立页面的示例 |
| `FriendLink/` | 友链页示例，展示 `layout: page` 的用法 |
| `.github/workflows/trigger.yml` | 推送后通知博客仓库重建，博客未就绪时自动跳过 |

## 文章写法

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
- `layout: page`：独立页面，不显示日期、目录和评论
- `layout: shuoshuo`：短内容
- 不带 `layout` 的 Markdown 不会进入文章流

`cover` 支持文章相对路径、`public/` 根路径和 `https://` 外链。

## 链接格式

构建依赖标准 Markdown 链接，因此 Vault 需要：

```jsonc
// .obsidian/app.json
{
  "useMarkdownLinks": true,
  "newLinkFormat": "relative",
  "alwaysUpdateLinks": true
}
```

控制台的「初始化博客环境」会把这些设置写好，无需手动配置。

## 为什么 `.obsidian/` 不进版本库

```gitignore
.obsidian/
```

- 工作区布局、缓存等每台设备不同
- `.obsidian/plugins/*/data.json` 保存着 GitHub PAT，一旦提交就会泄露

需要同步编辑器设置时，请手动挑选具体文件，不要整体提交该目录。
