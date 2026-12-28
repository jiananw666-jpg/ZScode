# Windows x64 便携包组件

依赖版本、来源和完整性摘要由 [package-lock.json](../package-lock.json) 固定。源码包需先执行 `npm ci --ignore-scripts`，便携包包含本平台的运行与编译依赖。下表列出主组件。

| 组件 | 用途与来源 | 便携包内对应位置 |
| --- | --- | --- |
| [Node.js 24.14.0](https://nodejs.org/dist/v24.14.0/) | 加载 TypeScript、请求模型、运行终端。按 [SHA-256 清单](https://nodejs.org/dist/v24.14.0/SHASUMS256.txt) 校验 | `vendor/node/node.exe`、`vendor/licenses/Node.txt` |
| [ripgrep 15.2.0](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0) | Glob 和 Grep 通过子进程调用 | `vendor/bin/rg.exe` 和 `vendor/licenses/` 下的 ripgrep 与 PCRE2 声明 |
| [Git for Windows 2.56.0.windows.4](https://github.com/git-for-windows/git/releases/tag/v2.56.0.windows.4) | 工作树和差异摘要，以子进程调用。使用 MinGit x64。可查阅 [Git 源码](https://github.com/git-for-windows/git/tree/v2.56.0.windows.4) 和 [Windows 构建工具](https://github.com/git-for-windows/build-extra) | `vendor/git/` 中的 `LICENSE.txt`、各组件许可、版权声明与程序 |
| TypeScript 5.9.3、@types/node 24.19.5、undici-types | 编译与类型检查 | `node_modules/` 下各包的许可证 |
| [typescript-language-server 6.1.0](https://github.com/typescript-language-server/typescript-language-server) | JavaScript 和 TypeScript 语言服务 | `node_modules/typescript-language-server`，通过 stdio 启动 |
| [pdfjs-dist 6.5.438](https://github.com/mozilla/pdf.js) | 本机提取 PDF 文本 | `node_modules/pdfjs-dist` 下的构建文件、字体、字符表以及许可文本 |
| [@napi-rs/canvas 1.2.1](https://github.com/Brooooooklyn/canvas) | 图片解码、缩略图与 PDF 支持 | `node_modules/@napi-rs/`，包括 Windows x64 原生组件、许可与组件清单 |
| [quickjs-emscripten-core 0.32.0](https://github.com/justjake/quickjs-emscripten) 和 @jitl 的对应版本 | 隔离的工作流 JavaScript 解释器 | `node_modules/quickjs-emscripten-core`、`node_modules/@jitl/`，含 WebAssembly 文件与类型 |

便携包的 MinGit 保留原始可执行文件和库。为避免引入其他安装的系统设置，移除了 `etc/gitconfig` 末尾的外部配置引用，另省略了一份可选的 Expat 版本变更日志。用户自身的 Git 配置及项目配置仍可影响 Git 行为。

## 启动线稿

[线稿](line-art.png)和标题在构建前制成单色遮罩，随源码分发为 `assets/portrait.gz`。解压后依次存放人物和标题，每幅图使用两个小端无符号 16 位整数表示宽、高，其后是按行排列的单字节墨色覆盖率。默认显示紧凑的等宽字符标记。显式启用 Sixel 后读取本地遮罩，按窗口大小缩放并编码。终端未透传图形指令时可切回默认标记。

## 构建时对照的 SHA-256

```text
63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088  win-x64/node.exe
71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5  ripgrep-15.2.0-x86_64-pc-windows-msvc.zip
e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877  MinGit-2.56.0.4-64-bit.zip
```

以上是第三方输入文件的值。整包校验值见 GitHub Releases 附件。Windows PowerShell 由系统提供。
