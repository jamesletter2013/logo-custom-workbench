import AppKit
import Vision
import Network
import ImageIO
import Foundation

let allowedOrigins: Set<String> = [
    "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site",
    "http://127.0.0.1:8768", "http://localhost:8768"
]
let port: UInt16 = 47831
let maximumBody = 24 * 1024 * 1024
let session = UUID().uuidString + UUID().uuidString
let workQueue = DispatchQueue(label: "studio.order.work")
var latestFolder: URL?

struct HelperError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

func imageFrom(_ data: Data) throws -> CGImage {
    guard data.count <= 18 * 1024 * 1024,
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 10000, height <= 10000, width * height <= 24_000_000,
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        throw HelperError("截图尺寸过大或不是有效图片，请截取单个订单")
    }
    return image
}

func dataFromImageURL(_ value: String) throws -> Data {
    guard value.hasPrefix("data:image/png;base64,") || value.hasPrefix("data:image/jpeg;base64,"),
          let comma = value.firstIndex(of: ","),
          let data = Data(base64Encoded: String(value[value.index(after: comma)...])) else {
        throw HelperError("请粘贴或选择 PNG、JPG 订单截图")
    }
    return data
}

func recognize(_ data: Data) throws -> [String: Any] {
    let image = try imageFrom(data)
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.006
    try VNImageRequestHandler(cgImage: image).perform([request])
    let bitmap = NSBitmapImageRep(cgImage: image)
    let observations = request.results ?? []
    var records = observations.compactMap { observation -> (String, CGRect, Bool)? in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        let left = max(0, Int(box.minX * CGFloat(image.width)))
        let right = min(image.width - 1, Int(box.maxX * CGFloat(image.width)))
        let top = max(0, Int((1 - box.maxY) * CGFloat(image.height)))
        let bottom = min(image.height - 1, Int((1 - box.minY) * CGFloat(image.height)))
        var coloured = 0, ink = 0
        if left < right && top < bottom {
            for y in stride(from: top, through: bottom, by: 2) {
                for x in stride(from: left, through: right, by: 2) {
                    guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { continue }
                    let r = color.redComponent, g = color.greenComponent, b = color.blueComponent
                    if min(r, g, b) < 0.7 {
                        ink += 1
                        if b > 0.45 && b > r * 1.05 && r > g * 1.35 && b > g * 1.5 { coloured += 1 }
                    }
                }
            }
        }
        return (candidate.string, box, ink > 4 && Double(coloured) / Double(ink) > 0.35)
    }
    // Group by visual row before sorting horizontally; comparators stay transitive.
    records.sort { $0.1.midY > $1.1.midY }
    var rows: [[(String, CGRect, Bool)]] = []
    for record in records {
        if let index = rows.indices.last,
           abs(rows[index][0].1.midY - record.1.midY) < min(rows[index][0].1.height, record.1.height) * 0.55 {
            rows[index].append(record)
        } else { rows.append([record]) }
    }
    let sorted = rows.flatMap { $0.sorted { $0.1.minX < $1.1.minX } }
    var textLines: [String] = []
    for row in rows {
        let segments = row.sorted { $0.1.minX < $1.1.minX }
        var line = "", previous: CGRect?
        for record in segments {
            if let previous, record.1.minX - previous.maxX > max(24 / CGFloat(image.width), previous.height * 2.5) {
                textLines.append(line); line = ""
            }
            line += (line.isEmpty ? "" : " ") + record.0
            previous = record.1
        }
        if !line.isEmpty { textLines.append(line) }
    }
    let text = textLines.joined(separator: "\n")
    let remark = sorted.filter { $0.2 }.map { $0.0 }.joined(separator: "\n")
    return ["text": text, "remarkText": remark, "lineCount": sorted.count]
}

func safeName(_ value: String) -> String {
    let disallowed = CharacterSet(charactersIn: "/\\:*?\"<>|\n\r\t").union(.controlCharacters)
    let result = value.components(separatedBy: disallowed).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
    return String((result.isEmpty || result == "." || result == ".." ? "定制订单" : result).prefix(65))
}

func copyPacket(_ packet: [String: Any], board: NSPasteboard = .general, root: URL? = nil) throws -> [String: Any] {
    guard let orderNo = packet["orderNo"] as? String, orderNo.count <= 200,
          let revision = packet["revision"] as? Int, revision > 0,
          let summary = packet["summary"] as? String, !summary.isEmpty, summary.utf8.count <= 60000,
          let proof = packet["proof"] as? String,
          let plt = packet["plt"] as? String, plt.hasPrefix("IN;"), plt.utf8.count <= 8 * 1024 * 1024 else {
        throw HelperError("交接文件不完整，请重新生成已确认版本")
    }
    let png = try dataFromImageURL(proof)
    let image = try imageFrom(png)
    guard image.width > 0 else { throw HelperError("效果图生成失败") }
    let base = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("LogoStudioHandoff", isDirectory: true)
    let folder = base.appendingPathComponent("\(safeName(orderNo))_V\(revision)_\(UUID().uuidString.prefix(8))", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let files = [folder.appendingPathComponent("订单信息.txt"), folder.appendingPathComponent("效果确认.png"), folder.appendingPathComponent("生产轮廓.plt")]
    do {
        try Data(("\u{FEFF}" + summary).utf8).write(to: files[0], options: .atomic)
        try png.write(to: files[1], options: .atomic)
        try Data(plt.utf8).write(to: files[2], options: .atomic)
        let items = files.enumerated().map { index, url -> NSPasteboardItem in
            let item = NSPasteboardItem()
            item.setString(url.absoluteString, forType: .fileURL)
            if index == 0 {
                item.setString(summary, forType: .string)
                item.setPropertyList(files.map { $0.path }, forType: NSPasteboard.PasteboardType("NSFilenamesPboardType"))
            }
            return item
        }
        board.clearContents()
        guard board.writeObjects(items) else { throw HelperError("系统剪贴板写入失败，请重试") }
    } catch {
        try? FileManager.default.removeItem(at: folder)
        throw error
    }
    latestFolder = folder
    return ["ok": true, "fileCount": files.count, "files": files.map { $0.lastPathComponent }, "folder": folder.path]
}

final class HTTPPeer {
    let connection: NWConnection
    var received = Data()
    var finished = false
    let queue: DispatchQueue
    init(_ connection: NWConnection) {
        self.connection = connection
        self.queue = DispatchQueue(label: "studio.order.http.\(UUID().uuidString)")
    }
    func start() {
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 90) { [weak self] in if let self, !self.finished { self.finished = true; self.connection.cancel() } }
        read()
    }
    func read() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, complete, error in
            if let data { received.append(data) }
            if received.count > maximumBody + 16384 { respond(413, ["error": "文件过大，请截取单个订单"], origin: nil); return }
            if consume() { return }
            if complete || error != nil { connection.cancel(); finished = true; return }
            read()
        }
    }
    func consume() -> Bool {
        guard !finished else { return true }
        let boundary = Data("\r\n\r\n".utf8)
        guard let range = received.range(of: boundary) else {
            if received.count > 16384 { respond(431, ["error": "请求头过长"], origin: nil); return true }
            return false
        }
        guard range.lowerBound <= 16384, let header = String(data: received[..<range.lowerBound], encoding: .utf8) else {
            respond(400, ["error": "请求格式无效"], origin: nil); return true
        }
        let lines = header.components(separatedBy: "\r\n")
        let request = lines[0].split(separator: " ")
        guard request.count == 3 else { respond(400, ["error": "请求格式无效"], origin: nil); return true }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].lowercased()
            guard headers[key] == nil else { respond(400, ["error": "请求头重复"], origin: nil); return true }
            headers[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let origin = headers["origin"]
        guard let origin, allowedOrigins.contains(origin), ["127.0.0.1:\(port)", "localhost:\(port)"].contains(headers["host"] ?? "") else {
            respond(403, ["error": "只允许定制工作台连接此助手"], origin: nil); return true
        }
        let method = String(request[0]), path = String(request[1])
        guard ["/v1/health", "/v1/recognize", "/v1/copy"].contains(path) else { respond(404, ["error": "接口不存在"], origin: origin); return true }
        guard headers["transfer-encoding"] == nil, let length = Int(headers["content-length"] ?? "0"), length >= 0, length <= maximumBody else {
            respond(400, ["error": "请求长度无效"], origin: origin); return true
        }
        if method == "OPTIONS" { respond(200, ["ok": true], origin: origin); return true }
        if method == "GET" && path == "/v1/health" {
            respond(200, ["name": "logo-studio-order-helper", "protocol": 1, "version": "1.0.0", "platform": "macOS", "session": session], origin: origin); return true
        }
        guard method == "POST", headers["content-type"]?.lowercased().hasPrefix("application/json") == true, headers["x-logo-studio-session"] == session else {
            respond(403, ["error": "请从工作台重新连接本机助手"], origin: origin); return true
        }
        guard received.count >= range.upperBound + length else { return false }
        guard received.count == range.upperBound + length,
              let json = try? JSONSerialization.jsonObject(with: received[range.upperBound...]) as? [String: Any] else {
            respond(400, ["error": "请求内容无效"], origin: origin); return true
        }
        finished = true
        workQueue.async { [self] in
            do {
                if path == "/v1/recognize" {
                    guard let value = json["image"] as? String else { throw HelperError("缺少订单截图") }
                    send(200, try recognize(dataFromImageURL(value)), origin: origin)
                } else if path == "/v1/copy" {
                    DispatchQueue.main.async { [self] in
                        do { send(200, try copyPacket(json), origin: origin) }
                        catch { send(422, ["error": error.localizedDescription], origin: origin) }
                    }
                } else { send(404, ["error": "接口不存在"], origin: origin) }
            } catch { send(422, ["error": error.localizedDescription], origin: origin) }
        }
        return true
    }
    func respond(_ status: Int, _ body: [String: Any], origin: String?) { finished = true; send(status, body, origin: origin) }
    func send(_ status: Int, _ body: [String: Any], origin: String?) {
        let data = (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])) ?? Data("{}".utf8)
        var header = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Error")\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: \(data.count)\r\n"
        if let origin { header += "Access-Control-Allow-Origin: \(origin)\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-Logo-Studio-Session\r\nAccess-Control-Allow-Private-Network: true\r\n" }
        connection.send(content: Data((header + "\r\n").utf8) + data, completion: .contentProcessed { [self] _ in connection.cancel() })
    }
}

final class HelperApp: NSObject, NSApplicationDelegate {
    var statusItem: NSStatusItem?
    var listener: NWListener?
    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "定制交接"
        let menu = NSMenu()
        let label = NSMenuItem(title: "订单识别与交接助手已开启", action: nil, keyEquivalent: "")
        label.isEnabled = false
        menu.addItem(label)
        menu.addItem(NSMenuItem(title: "打开定制工作台", action: #selector(openSite), keyEquivalent: ""))
        menu.addItem(NSMenuItem(title: "查看交接文件", action: #selector(openFiles), keyEquivalent: ""))
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "退出助手", action: #selector(quit), keyEquivalent: "q"))
        for entry in menu.items { entry.target = self }
        item.menu = menu
        statusItem = item
        do {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!)
            let server = try NWListener(using: parameters)
            server.newConnectionHandler = { HTTPPeer($0).start() }
            server.stateUpdateHandler = { state in
                if case .failed = state {
                    DispatchQueue.main.async { NSApp.terminate(nil) }
                }
            }
            server.start(queue: DispatchQueue(label: "studio.order.listener"))
            listener = server
        } catch { NSApp.terminate(nil) }
    }
    func application(_ application: NSApplication, open urls: [URL]) { }
    @objc func openSite() { NSWorkspace.shared.open(URL(string: "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site")!) }
    @objc func openFiles() {
        let folder = latestFolder ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("LogoStudioHandoff")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        NSWorkspace.shared.open(folder)
    }
    @objc func quit() { NSApp.terminate(nil) }
}

func printJSON(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--recognize" {
    do { try printJSON(recognize(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])))) }
    catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.contains("--self-test") {
    do {
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("logo-helper-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let packet: [String: Any] = ["orderNo": "../../订单测试", "revision": 3, "summary": "订单备注：测试，不发送", "proof": "data:image/png;base64," + png.base64EncodedString(), "plt": "IN;SP1;PU0,0;PD40,40;PU;SP0;"]
        let result = try copyPacket(packet, board: board, root: root)
        guard board.pasteboardItems?.count == 3,
              board.pasteboardItems?.allSatisfy({ $0.string(forType: .fileURL) != nil }) == true,
              board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])?.count == 3,
              board.string(forType: .string) == packet["summary"] as? String,
              let folder = result["folder"] as? String, folder.hasPrefix(root.path + "/") else { throw HelperError("剪贴板检查失败") }
        try printJSON(["ok": true, "fileItems": 3, "summaryPresent": true, "systemClipboardUnchanged": true])
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = HelperApp()
    app.delegate = delegate
    app.run()
}
