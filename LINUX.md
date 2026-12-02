# QuotaNest for Linux x64

需要 x86-64 Linux 图形桌面。安装包内含 Electron，无需另外安装 Node.js。

## Debian / Ubuntu

优先使用 `.deb`，它会安装应用菜单入口、图标、命令行入口及运行依赖，并为 Chromium 沙箱设置正确权限。

```sh
sudo apt install ./QuotaNest-1.0.16-linux-x64.deb
quotanest
```

卸载：`sudo apt remove quotanest`。用户配置不会随卸载删除。

## 压缩版

```sh
tar -xzf QuotaNest-1.0.16-linux-x64.tar.gz
cd QuotaNest-1.0.16-linux-x64
./run-quotanest.sh
```

压缩版需要系统已有 Electron 的 GTK、NSS、音频和图形运行库。若系统限制用户命名空间并提示 Chromium 沙箱权限错误，请优先使用 `.deb`，不需要关闭整个应用沙箱。

## 密钥和开机启动

- Web 密钥通过当前桌面的 GNOME Keyring / KWallet 加密保存。缺少可用密钥环时会给出提示，不会用固定明文密码代替系统密钥环。
- “开机启动”使用 XDG Autostart，写入当前用户配置目录的 `autostart/com.quotanest.widget.desktop`；关闭选项会移除此条目。
- GNOME 等桌面的托盘图标取决于桌面是否支持状态指示器；主面板仍会在启动时显示。
- Wayland 的置顶、移动窗口和托盘行为由桌面环境决定。

数据与加密密钥保存在 `~/.config/magpie-quota-widget/`（或 `$XDG_CONFIG_HOME/magpie-quota-widget/`）。Windows 的加密密钥不能直接复制到 Linux 使用，请在 Linux 中重新连接。

## 校验与构建

```sh
sha256sum -c QuotaNest-1.0.16-linux-x64.deb.sha256
sha256sum -c QuotaNest-1.0.16-linux-x64.tar.gz.sha256
```

源代码中运行 `npm ci`，再运行 `npm run dist:linux`，会生成 `.deb` 和 `.tar.gz`，归档在 `release/linux/`。构建脚本保留 Linux 可执行文件权限和沙箱权限，不需要在 Windows 上安装 WSL 或 Docker。

平台依据：[Electron 登录启动接口](https://www.electronjs.org/docs/latest/api/app#appsetloginitemsettingssettings-macos-windows)、[Electron 密钥存储](https://www.electronjs.org/docs/latest/api/safe-storage)、[XDG Autostart](https://specifications.freedesktop.org/autostart/latest/)。
