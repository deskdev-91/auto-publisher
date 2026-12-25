# 自动发布器 · AutoPublisher

Windows 桌面小程序：给本机的自研项目做「改完 → 自检 → 提交推送 → 挂安装包」的自动流水线。

**v1.0.3**

## 功能

- 项目列表管理：任意本地 git 仓库都能加进来，单独配置发布方式
- 三种发布方式：只提交推送 / 推送 + GitHub Release 挂安装包 / 跑项目自带脚本
- 六个项目全部走「推送 + Release」：天气、北京时间小窗、空格键模拟器、鼠标模拟器、虚拟实验室、自动发布器，每次发版都自动上传便携包（exe + 说明 + 预览）
- 便携包由 `tools\bundle.ps1` 现场组装（成品 exe 变了自动跟着变），入口是 `tools\bundle-*.cmd`，无需重编 exe
- 自检：括号配对粗检 + node 语法检查 + 自定义检查命令，构建命令可选
- 保护：60 秒安静期（改一半不动手）、单项目单实例、打包在临时目录进行
- 检查间隔用滑动杆调：1 分钟 ～ 5 小时随意拖，另带 1 分钟 / 5 分钟 / 15 分钟 / 30 分钟 / 1 小时 / 3 小时 / 5 小时 快捷档位；托盘常驻、开机自启可选
- 配置全在 data\projects.json，换机器拷走即可

## 目录

- `desktop\Host.cs`：WinForms + WebView2 宿主，提供文件、进程、HTTP、凭据等桥接
- `src\`：前端（index.html / assets\app.js / assets\style.css）
- `desktop\lib\`：WebView2 托管库
- `build.ps1`：编译脚本（需 pwsh 7）

## 编译

```
pwsh -NoProfile -File .\build.ps1
```

产物 `AutoPublisher.exe` 需要和 `app\`、三个 WebView2 dll 放在同一层。