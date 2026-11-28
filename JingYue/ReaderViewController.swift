import UIKit
import WebKit

/// 网页主题 → 原生状态栏样式的单向桥。
/// 拆成独立对象是为了避免 WKUserContentController 强引用控制器造成循环。
final class ThemeBridge: NSObject, WKScriptMessageHandler {

    weak var target: ReaderViewController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "theme" else { return }
        let value = (message.body as? String) ?? "light"
        target?.applyTheme(dark: value == "dark")
    }
}

final class ReaderViewController: UIViewController {

    static let paperColor = UIColor(red: 0.965, green: 0.949, blue: 0.918, alpha: 1.0)
    private static let inkColor = UIColor(red: 0.059, green: 0.055, blue: 0.051, alpha: 1.0)

    private var webView: WKWebView?
    private let schemeHandler = LocalSchemeHandler()
    private let bridge = ThemeBridge()
    private var isDark = false

    override func viewDidLoad() {
        super.viewDidLoad()

        view.backgroundColor = ReaderViewController.paperColor
        bridge.target = self

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: LocalSchemeHandler.scheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        config.userContentController.add(bridge, name: "theme")
        // 标记原生环境：网页侧据此隐藏「添加到主屏幕」的提示
        let nativeFlag = WKUserScript(
            source: "window.__JY_NATIVE__ = true;",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(nativeFlag)

        let web = WKWebView(frame: .zero, configuration: config)
        web.translatesAutoresizingMaskIntoConstraints = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.showsHorizontalScrollIndicator = false
        web.allowsBackForwardNavigationGestures = false
        web.navigationDelegate = self
        view.addSubview(web)

        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        webView = web

        var components = URLComponents()
        components.scheme = LocalSchemeHandler.scheme
        components.host = LocalSchemeHandler.host
        components.path = "/index.html"
        if let url = components.url {
            web.load(URLRequest(url: url))
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        if isDark {
            return .lightContent
        }
        if #available(iOS 13.0, *) {
            return .darkContent
        }
        return .default
    }

    func applyTheme(dark: Bool) {
        guard dark != isDark else { return }
        isDark = dark
        view.backgroundColor = dark ? ReaderViewController.inkColor : ReaderViewController.paperColor
        setNeedsStatusBarAppearanceUpdate()
    }
}

extension ReaderViewController: WKNavigationDelegate {

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 页面加载完再挂主题监听，避免和网页自身的初始化抢时序
        let script = """
        (function () {
          if (window.__jyThemeHooked) { return; }
          window.__jyThemeHooked = true;
          function push() {
            var t = document.documentElement.getAttribute('data-theme');
            try { window.webkit.messageHandlers.theme.postMessage(t === 'dark' ? 'dark' : 'light'); } catch (e) {}
          }
          push();
          try {
            new MutationObserver(push).observe(document.documentElement, {
              attributes: true,
              attributeFilter: ['data-theme']
            });
          } catch (e) {}
        })();
        """
        webView.evaluateJavaScript(script, completionHandler: nil)
    }
}
