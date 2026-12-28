# Windows x64 便携包组件

运行核心仅导入 Node 标准库和项目内的 TypeScript 模块。开发依赖由 [package-lock.json](../package-lock.json) 固定。源码归档不包含编译器和下列二进制文件。

| 组件 | 用途与来源 | 便携包内对应位置 |
| --- | --- | --- |
| [Node.js 24.14.0](https://nodejs.org/dist/v24.14.0/) | 加载 TypeScript、请求模型、运行终端。按 [SHA-256 清单](https://nodejs.org/dist/v24.14.0/SHASUMS256.txt) 校验 | `vendor/node/node.exe`、`vendor/licenses/Node.txt` |
| [ripgrep 15.2.0](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0) | Glob 和 Grep 通过子进程调用 | `vendor/bin/rg.exe` 和 `vendor/licenses/` 下的 ripgrep 与 PCRE2 声明 |
| [Git for Windows 2.56.0.windows.4](https://github.com/git-for-windows/git/releases/tag/v2.56.0.windows.4) | 工作树和差异摘要，以子进程调用。使用 MinGit x64。可查阅 [Git 源码](https://github.com/git-for-windows/git/tree/v2.56.0.windows.4) 和 [Windows 构建工具](https://github.com/git-for-windows/build-extra) | `vendor/git/` 中的 `LICENSE.txt`、各组件许可、版权声明与程序 |
| TypeScript 5.9.3、Node 类型和 undici-types | 编译与类型检查 | `node_modules/` 下各包附带的许可文本 |

便携包的 MinGit 保留原始可执行文件和库。为避免引入其他安装的系统设置，移除了 `etc/gitconfig` 末尾的外部配置引用，另省略了一份可选的 Expat 版本变更日志。用户自身的 Git 配置及项目配置仍可影响 Git 行为。

## 构建时对照的 SHA-256

```text
63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088  win-x64/node.exe
71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5  ripgrep-15.2.0-x86_64-pc-windows-msvc.zip
e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877  MinGit-2.56.0.4-64-bit.zip
```

以上是第三方输入文件的值。整包校验值见 GitHub Releases 附件。Windows PowerShell 由系统提供。
