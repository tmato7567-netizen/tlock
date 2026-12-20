# TLock 文件加密器

本地全文件加密小应用：任意文件/整文件夹设密码加密成 `.tlock`，输对密码还原。
AES-256-GCM + PBKDF2 60 万轮，全部本地运行、不联网、不上传。密码忘了无找回。

- Windows：Tauri 安装包（.msi/.exe）
- Android：Capacitor APK
- iOS：Capacitor（真机安装需 Apple 开发者签名）；无签名时可用 PWA 版
- 网页/PWA：`www/index.html` 单文件即可用

方案与体积/签名说明见 [PLAN.md](PLAN.md)。核心测试：`node test/roundtrip.test.js`
