import Foundation
import WebKit

/// 把 App 包内的 `web/` 目录通过自定义协议暴露给 WKWebView。
///
/// 用自定义协议而不是 `file://` 的原因：`file://` 在 WebKit 里是「不透明源」，
/// localStorage / IndexedDB 的行为不可靠，而且相对路径的子资源容易被安全策略拦住。
/// 注册一个 scheme 之后，页面拥有稳定的源 `jingyue://localhost`，存储和普通网页一致。
final class LocalSchemeHandler: NSObject, WKURLSchemeHandler {

    static let scheme = "jingyue"
    static let host = "localhost"

    private let root: URL?

    override init() {
        if let resources = Bundle.main.resourceURL {
            let candidate = resources.appendingPathComponent("web", isDirectory: true)
            if FileManager.default.fileExists(atPath: candidate.path) {
                root = candidate
            } else {
                root = nil
            }
        } else {
            root = nil
        }
        super.init()
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else {
            respond(task, status: 400, body: Data(), type: "text/plain; charset=utf-8")
            return
        }

        guard let root = root else {
            respond(task, status: 500, body: Data("web bundle missing".utf8), type: "text/plain; charset=utf-8")
            return
        }

        var path = url.path
        if path.isEmpty || path == "/" {
            path = "/index.html"
        }
        if let decoded = path.removingPercentEncoding {
            path = decoded
        }
        while path.hasPrefix("/") {
            path.removeFirst()
        }

        guard !path.isEmpty, !path.contains("..") else {
            respond(task, status: 403, body: Data(), type: "text/plain; charset=utf-8")
            return
        }

        let fileURL = root.appendingPathComponent(path)
        guard FileManager.default.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL) else {
            respond(task, status: 404, body: Data("not found".utf8), type: "text/plain; charset=utf-8")
            return
        }

        respond(task, status: 200, body: data, type: LocalSchemeHandler.mimeType(for: fileURL.pathExtension))
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        // 读取是同步完成的，没有需要中断的工作
    }

    private func respond(_ task: WKURLSchemeTask, status: Int, body: Data, type: String) {
        guard let url = task.request.url else { return }
        let headers: [String: String] = [
            "Content-Type": type,
            "Content-Length": String(body.count),
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*"
        ]
        guard let response = HTTPURLResponse(
            url: url,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else { return }

        task.didReceive(response)
        if !body.isEmpty {
            task.didReceive(body)
        }
        task.didFinish()
    }

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm":
            return "text/html; charset=utf-8"
        case "css":
            return "text/css; charset=utf-8"
        case "js", "mjs":
            return "text/javascript; charset=utf-8"
        case "json", "webmanifest":
            return "application/json; charset=utf-8"
        case "txt":
            return "text/plain; charset=utf-8"
        case "svg":
            return "image/svg+xml"
        case "png":
            return "image/png"
        case "jpg", "jpeg":
            return "image/jpeg"
        case "gif":
            return "image/gif"
        case "webp":
            return "image/webp"
        case "woff":
            return "font/woff"
        case "woff2":
            return "font/woff2"
        case "ttf":
            return "font/ttf"
        case "otf":
            return "font/otf"
        default:
            return "application/octet-stream"
        }
    }
}
