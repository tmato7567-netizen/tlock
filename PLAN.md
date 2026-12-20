# TLock 全文件加密器 — 可行性方案（2026-12-20）

需求：Windows + 安卓 + iOS 全适配；所有文件格式（音乐/图片/视频/PDF/Word/任意文件、整文件夹）本地加密；
可下载安装的本地应用（不只是网页）；体积目标 20–30MB 以内（不行 100MB 也可）；放 GitHub。

## 结论：能做，体积目标可达

核心加密逻辑三端共用一份 JS（WebCrypto），界面共用一份 HTML，只换外壳：

| 端 | 外壳 | 安装包 | 预估体积 | 签名/安装限制 |
|---|---|---|---|---|
| Windows | Tauri 2（系统 WebView2） | .msi / .exe (NSIS) | **约 5–15MB** | 无代码签名证书时 SmartScreen 会弹"未知发布者"，点"仍要运行"可装；证书年费另算 |
| 安卓 | Capacitor 6 | .apk（直装）/ .aab（上架） | **约 5–10MB** | 自签名 APK 可直接下载安装（需允许"未知来源"）；上架 Google Play 需开发者账号（一次性 $25） |
| iOS | Capacitor 6 | .ipa | 约 5–10MB | **硬限制：无 Apple 开发者账号（$99/年）无法装到真机**，只能模拟器/未签名包；有账号可 TestFlight 分发或上架 App Store（加密类应用上架需出口合规声明） |
| 兜底 | PWA / 单文件 HTML | 浏览器"添加到主屏幕" | 50KB | iOS 上 PWA 可用，文件保存体验弱于原生；现有加密器就是这个形态 |

不用 Electron（动辄 100MB+），Tauri+Capacitor 都用系统 WebView，所以体积压得住。
注意：Tauri 在 Windows 依赖 WebView2 运行时，Win10/11 基本自带；极老系统需另装，安装包可捆绑引导。

## 加密设计（沿用已验证的现有加密器，格式兼容）

- AES-256-GCM，4MB 分块，块 IV 由随机基础 IV 异或块序号；原文件名/类型/大小加密在 meta 里。
- 密钥：PBKDF2-HMAC-SHA256 600,000 轮，16 字节随机盐（OWASP 推荐量级）。
- 格式 `.tlock`：魔数 `TLOCK001` + 头长 + JSON 头 + 分块密文；与现有单文件版互通，
  老文件在新应用里能解，新文件在老 HTML 里也能解。
- 全部本地运行、零联网、文件不上传；密码忘了无找回（界面须明示，先自测解密再删原文件）。
- 已知可改进项（此前安全测试结论，v2 再做，不阻塞第一版）：最低密码 12 位、AAD 绑头与块序号。
  tomato 已表示"不是国家机密、没必要太安全"，故第一版不加码。

## 本仓库结构（原型已搭好，未发布）

```
tlock-app/
├── core/tlock-core.js        # 三端共享加密核心（浏览器/WebView/Node 通用）
├── www/index.html            # 共享界面（现有加密器，含整文件夹/自选保存/预览）
├── www/manifest.webmanifest  # PWA
├── src-tauri/                # Windows 外壳（Tauri 配置 + Rust 入口）
├── capacitor.config.json     # 安卓/iOS 外壳配置
├── test/roundtrip.test.js    # 往返/错密码/篡改测试（已跑通）
└── .github/workflows/build.yml  # GitHub Actions 云端打包 Windows + 安卓
```

## 打包交付方式（本地应用下载）

本机（云端 Linux）没有 Windows/Android/iOS 工具链，安装包走 **GitHub Actions 云端构建**：
推到 GitHub 后自动产出 Windows .msi/.exe 和安卓 .apk，挂到 GitHub Releases 供下载安装；
iOS 构建需 macOS runner + 签名，见上表限制。本地开发机（tomato 的 Windows 电脑）也可装
Rust+Node 后 `npx tauri build` 自己打 Windows 包。

## 需要 tomato 提供/拍板

1. **GitHub 账号**：仓库建在谁名下（公开还是私有）。我不擅自建公开仓库/发布，等授权。
2. **iOS 路线**：有没有/愿不愿意开 Apple 开发者账号（$99/年）。没有的话 iOS 先用 PWA 兜底，
   Windows+安卓先出安装包。
3. 应用名/图标：暂定 TLock，可改。

## 第一版已完成（本原型）

- 共享核心 `core/tlock-core.js` 抽取完成，Node 实测：0B/1B/1KB/5MB+ 多分块往返字节一致、
  错密码拒绝、篡改密文拒绝、中文文件名 meta 正常。
- 共享界面、Tauri/Capacitor 配置、Actions 打包流水线骨架就绪。
- 未做：真实安装包构建（等 GitHub 仓库）、应用图标、原生文件选择/保存插件接线
  （界面现有 File System Access API 在 WebView 里可能受限，需按端适配，属第二步）。
