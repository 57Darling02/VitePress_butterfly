# Vendored: Obsidian Git

The plugin bundles a fixed copy of [Obsidian Git](https://github.com/Vinzent03/obsidian-git)
so that setup works without the user installing a second plugin by hand.

| | |
|---|---|
| 项目 | Obsidian Git |
| 作者 | Vinzent (https://github.com/Vinzent03) |
| 版本 | 2.38.2（固定，不随上游更新） |
| 许可 | MIT |
| 来源 | 该版本发布的三件套：`main.js` / `manifest.json` / `styles.css` |

## Why a fixed version

The publisher drives Obsidian Git through its internal `gitManager` object,
which is not a public API. Pinning the version means an upstream refactor
cannot break a working setup silently; moving to a newer version is a
deliberate change that goes through our own release.

## 文件

```text
main.vendored      ← 上游 main.js
manifest.vendored  ← 上游 manifest.json
styles.vendored    ← 上游 styles.css
askpass.vendored   ← 上游 obsidian_askpass.sh（桌面凭据助手）
```

扩展名改成 `.vendored` 是为了让 esbuild 以 `text` loader 内联它们，而不是当成模块解析。

## MIT 许可

```text
MIT License

Copyright (c) Vinzent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
