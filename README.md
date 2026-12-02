<p align="center">
  <img src="./magpie.svg" width="80" alt="QuotaNest 标志">
</p>
<h1 align="center">QuotaNest</h1>
<p align="center"><strong>AI 额度桌面看板 · 让每一份额度，一眼可见</strong></p>
<p align="center">
  <a href="https://github.com/afustellar/magpie-quota-widget/releases/latest">下载最新版</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#首次连接">首次连接</a> ·
  <a href="./LINUX.md">Linux 安装说明</a>
</p>

QuotaNest 连接你的 **Magpie Web**，把多个 AI 供应商的剩余额度、重置时间与使用趋势集中到桌面。需要详细查看时打开总览，专注工作时留下一个可置顶的小窗。

支持 **Windows x64 / Linux x64**。发行包内含运行环境，安装后即可启动，无需另装 Node.js。

## 界面预览

### 额度总览

账户、额度周期、使用比例和重置时间集中显示，下方趋势图跟随当前选中的周期。

![QuotaNest 当前版本的额度总览](./docs/screenshots/overview.png)

### 桌面小窗

拖动标题区域调整位置，随手刷新、置顶或切换账户；轮播速度与额度刷新间隔分别设置。

<img src="./docs/screenshots/widget.png" width="360" alt="QuotaNest 桌面小窗，含刷新、置顶和轮播选择">

<details>
<summary>展开查看账户明细</summary>

![QuotaNest 账户明细](./docs/screenshots/accounts.png)

</details>

> 配图由当前版本界面重新截取，额度与账户均为虚构示例；设置页展示未连接状态。

## 下载与安装

当前版本：**v1.0.16**。完整文件见 [GitHub Releases](https://github.com/afustellar/magpie-quota-widget/releases/tag/v1.0.16)。

| 平台 | 下载 | 安装方式 |
| --- | --- | --- |
| Windows x64 | [QuotaNest 安装程序 `.exe`](https://github.com/afustellar/magpie-quota-widget/releases/download/v1.0.16/QuotaNest-Setup-1.0.16-x64.exe) | 双击安装，可选择安装目录 |
| Debian / Ubuntu x64 | [Linux 安装包 `.deb`](https://github.com/afustellar/magpie-quota-widget/releases/download/v1.0.16/QuotaNest-1.0.16-linux-x64.deb) | `sudo apt install ./QuotaNest-1.0.16-linux-x64.deb` |
| 其他 Linux x64 桌面 | [Linux 压缩包 `.tar.gz`](https://github.com/afustellar/magpie-quota-widget/releases/download/v1.0.16/QuotaNest-1.0.16-linux-x64.tar.gz) | 解压后运行 `./run-quotanest.sh` |

下载后可使用 [SHA256SUMS.txt](https://github.com/afustellar/magpie-quota-widget/releases/download/v1.0.16/SHA256SUMS.txt) 校验文件。Linux 的运行依赖、托盘支持与密钥环配置详见 [LINUX.md](./LINUX.md)。

## 首次连接

准备一个可访问的 Magpie Web 服务，以及你自己的 **Web 登录密钥**。

1. 启动 QuotaNest，进入「设置」。
2. 填入 Magpie Web 的 HTTP / HTTPS 服务地址。
3. 粘贴 Web 登录链接中 `?k=` 后的密钥，点击「连接」。
4. 连接成功后即可在「额度总览」和桌面小窗中查看数据。

![QuotaNest 首次启动的空白连接设置](./docs/screenshots/settings.png)

Web 登录密钥与「设置 → 共享」中的网关密钥用途不同，请使用 Web 登录密钥。软件首次启动时，服务地址与密钥均为空。

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 多供应商、多账户 | 集中查看 Magpie Web 返回的账户，支持按名称或账号搜索 |
| 多额度周期 | 按供应商提供的数据切换 5 小时、7 天、本月等周期 |
| 用量与重置时间 | 显示已用、剩余、使用比例和重置倒计时；未知数据保留为空 |
| 趋势图 | 查看历史用量，悬停采样点显示时间及已用、剩余比例 |
| 桌面小窗 | 支持拖动、置顶、账户切换、自动轮播与一键打开总览 |
| 自动刷新 | 默认每 5 秒更新，可调整间隔、关闭自动刷新或手动刷新 |
| 托盘与开机启动 | 单击托盘切换小窗，双击打开总览，开机启动可在设置中调整 |
| 网页入口 | 成功连接后，可从总览打开对应的 Magpie Web 控制台 |

关闭窗口会隐藏到托盘。需要完全退出时，在托盘菜单中选择「退出 QuotaNest」。Windows 托盘图标也可能位于任务栏的隐藏图标区。

## 数据与隐私

- 服务地址与 Web 密钥由使用者自行填写。源码和发行包不附带个人账户、登录 Cookie、缓存或预先保存的连接配置。
- Web 密钥通过 Electron `safeStorage` 和当前用户的系统密钥服务加密保存。Linux 需要 GNOME Keyring / KWallet 等可用密钥环。
- 应用配置位于系统用户目录：Windows 为 `%APPDATA%\magpie-quota-widget\`，Linux 为 `~/.config/magpie-quota-widget/`（或 `$XDG_CONFIG_HOME/magpie-quota-widget/`）。该目录不属于项目源码。
- 更换电脑或操作系统后，请重新填写并验证连接；系统加密密钥不可直接跨系统使用。

## 从源码运行

需要 **Node.js 22.12 或更高版本**。

```sh
git clone https://github.com/afustellar/magpie-quota-widget.git
cd magpie-quota-widget
npm ci
npm start
```

Windows PowerShell 如限制脚本执行，可将 `npm` 换为 `npm.cmd`。

## 构建发行包

```sh
# Windows x64 安装程序，需要在 Windows 上构建
npm run dist:win

# Linux x64 .deb 与 .tar.gz，也可从 Windows 交叉构建
npm run dist:linux
```

产物分别输出到 `release/` 和 `release/linux/`，同时生成 SHA-256 校验文件。Git 仓库保留应用源码、构建脚本和文档配图；本地验证脚本、运行日志、用户配置与安装包不参与源码上传。
