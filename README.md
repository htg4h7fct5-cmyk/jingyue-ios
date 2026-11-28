# 静阅 · iOS 原生外壳

把「静阅」网页版包成可自签安装的 iOS App。网页资源全部打包进 App 内，装好之后**完全离线可用**，打开时不需要网络。

不需要 Mac：编译在 GitHub Actions 的 macOS 机器上完成，产出一个**未签名 .ipa**，你用自己的 Apple ID 自签后装到手机。

---

## 目录结构

```
jingyue-ios/
├── project.yml                     XcodeGen 工程描述（不提交 .xcodeproj）
├── JingYue/
│   ├── AppDelegate.swift           程序入口
│   ├── SceneDelegate.swift         窗口装配
│   ├── ReaderViewController.swift  WKWebView 容器 + 状态栏主题联动
│   ├── LocalSchemeHandler.swift    自定义协议，从 App 包内读文件
│   ├── Assets.xcassets/            App 图标（1024，iOS 14+ 单尺寸）
│   └── web/                        网页资源（由 Scripts/sync-web.sh 生成）
├── Scripts/sync-web.sh             从 ../bookreader 同步网页资源进来
└── .github/workflows/build-ipa.yml 云端编译出未签名 ipa
```

## 拿到 ipa 的三步

1. **建仓库**：在 GitHub 新建一个仓库（私有也行），把本目录下的所有文件推上去。
   `.github/workflows/build-ipa.yml` 必须在仓库里，否则没有编译按钮。

2. **跑工作流**：仓库页面 → `Actions` → 左侧 `Build unsigned IPA` → 右侧 `Run workflow`。
   大约 3～5 分钟，绿勾之后进入那次运行，页面底部 `Artifacts` 里下载 `JingYue-unsigned-ipa`。

3. **解压**：下载到的 zip 解压出 `JingYue-unsigned.ipa`。

> 工作流也会在每次 push 到 main 时自动构建，想要最新包直接去 Artifacts 拿就行。

## 自签安装（Windows）

用 [Sideloadly](https://sideloadly.io/)（免费，Windows/macOS 都有）：

1. 手机用数据线连电脑，信任此电脑
2. 打开 Sideloadly，把 `JingYue-unsigned.ipa` 拖进 `IPA` 栏
3. `Apple ID` 填你的 Apple ID，点 `Start`，输入密码（以及双重验证的验证码）
4. 装完后手机进入 **设置 → 通用 → VPN与设备管理 → 开发者App**，点你的 Apple ID，选择「信任」
5. 回主屏，图标已经在桌面上了

macOS 上也可以走 AltStore / Sideloadly；如果你有开发者证书，用 ESign、爱思助手等工具签同一个 ipa 流程一样。

## 三个必须知道的限制

**免费 Apple ID 自签 7 天过期。** 到期后 App 打不开，要重新连电脑签一次。要长期用得买 99 美元/年的开发者账号，或者用 AltStore（AltServer 在电脑常驻，同一 Wi-Fi 下自动续签）。这是苹果的规则，不是这个 App 的问题。

**Bundle ID 冲突。** 默认是 `com.jingyue.reader`。如果自签工具报「已存在相同 Bundle ID 的应用」，在 Sideloadly 里勾选 `Change Bundle ID` 或者手工改一个你自己的前缀（比如 `com.你的名字.jingyue`）。

**PDF 可能变慢。** pdf.js 的 Web Worker 在自定义协议下无法创建，会退回主线程解析。几十页的 PDF 感觉不明显，几百页的扫描版会慢一些。EPUB 和 TXT 不受影响。

## 和网页版的区别

| | 原生 App | PWA（添加到主屏幕） |
|---|---|---|
| 离线 | 资源在包内，永远可用 | 靠 Service Worker 缓存，清缓存会丢 |
| 打开速度 | 快，无白屏 | 稍慢 |
| 安装 | 需自签，7 天续签 | 一次添加，长期有效 |
| 升级 | 重新打包安装 | 刷新即最新 |
| 图标与全屏 | 原生 | 已经很接近原生 |

书籍数据存在 App 沙盒里的 WKWebView 存储中（相当于独立浏览器），和 Safari 里的 PWA **互不相通**。换了载体要重新导入一次书。

## 改了网页代码怎么办

```bash
Scripts/sync-web.sh          # 默认从 ../bookreader 同步
git add -A && git commit -m "update web" && git push
```

推上去之后 Actions 自动重跑，重新下载 ipa 再签一次即可。

## 想改 Bundle ID / 版本号

改 `project.yml` 里的 `PRODUCT_BUNDLE_IDENTIFIER`、`MARKETING_VERSION`、`CURRENT_PROJECT_VERSION`，推上去重新构建。

## 本机没有 Xcode 也想看工程

`.xcodeproj` 是构建时用 XcodeGen 生成的，仓库里不存。有 Mac 的话：

```bash
brew install xcodegen
xcodegen generate
open JingYue.xcodeproj
```

然后选真机，在 `Signing & Capabilities` 里勾上你的 Team，`Product → Archive` 导出，一步到位装上，不需要再自签。
