# 本地服务（Go 单二进制）

直接打开根目录的 `index.html` 即可使用大部分工具；需要本地 HTTP 或在支持的浏览器中启用 PWA 时，可以运行 Go 单二进制。它只托管嵌入的静态站点，不依赖 Go、Python 或 Node 运行，也不提供额外的本地 DNS API 或 WebView。

## 下载与运行

1. 打开 [WebTools Releases](https://github.com/cnzhanglu/webtools/releases/latest)，按下表选择并解压；如需校验，下载同一 Release 的 `SHA256SUMS`。
2. Linux / macOS 在终端运行 `./webtools`；Windows 运行 `webtools.exe`（PowerShell 中可用 `.\webtools.exe`）。
3. 程序会在支持的桌面环境尝试打开默认浏览器。无图形界面或打开失败时，手动访问终端显示的 URL（默认 `http://127.0.0.1:8080`）。
4. 在终端按 Ctrl+C 停止服务。

| 系统 | Intel / AMD 64 位 | ARM64（包括 Apple Silicon） |
|---|---|---|
| Windows | `webtools-windows-amd64.zip` | `webtools-windows-arm64.zip` |
| macOS | `webtools-darwin-amd64.tar.gz` | `webtools-darwin-arm64.tar.gz` |
| Linux | `webtools-linux-amd64.tar.gz` | `webtools-linux-arm64.tar.gz` |

## 参数

| 参数 | 说明 |
|---|---|
| `--host` | 默认 `127.0.0.1`，只允许本机访问；需要局域网共享时可设为 `0.0.0.0`。服务没有鉴权，不宜暴露到公网。 |
| `--port` | 默认 `8080`。端口被占用时尝试后续端口，显示并打开实际监听端口；`0` 表示由系统分配。 |
| `--open=false` | 不自动打开浏览器，适合后台或命令行使用。 |
| `--version` | 显示构建时嵌入的 WebTools 提交 SHA。 |

## 构建与发布

[Local binary](https://github.com/cnzhanglu/webtools/actions/workflows/local-binary.yml) 从当前提交提取静态文件，在 GitHub Actions 临时目录构建六个平台。推送 `dev` 生成 Actions 测试附件，不发布 Release；推送 `main` 在六个包构建成功后发布到本仓库 Releases。Release 与提交一一对应，附带校验和。

构建脚本和 Go 源码在 `.github/local-binary/`。本地构建时需要 Bash、Git、Go 1.22+ 和 Python 3；网页发布不运行这套流程。脚本嵌入的是当前 **已提交** 的静态文件：

```bash
bash .github/local-binary/build.sh test
bash .github/local-binary/build.sh build linux amd64 "${TMPDIR:-/tmp}/webtools-release"
```

[旧 goBuild Releases](https://github.com/cnzhanglu/webtools-goBuild/releases) 只作为历史下载入口。
