// Appended to the helper's declarations by test-product-search.mjs. This uses
// real ImageIO/Vision feature prints and never initializes NSApplication or a
// pasteboard. The first two command-line arguments are local image fixtures.
func productSearchCheck(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    guard condition() else { throw HelperError(message) }
}

func productSearchRejects(_ message: String, _ operation: () throws -> Void) throws {
    var rejected = false
    do { try operation() } catch { rejected = true }
    try productSearchCheck(rejected, message)
}

func productSearchRows(_ result: [String: Any]) throws -> [(String, Double)] {
    guard let records = result["matches"] as? [[String: Any]], let _ = result["missing"] as? [String] else {
        throw HelperError("商品匹配返回格式错误")
    }
    return try records.map { record in
        guard let id = record["id"] as? String, let distance = record["distance"] as? Double,
              distance.isFinite, distance >= 0, record.count == 2 else {
            throw HelperError("匹配应包含原始距离，不应包含概率")
        }
        return (id, distance)
    }
}

do {
    guard CommandLine.arguments.count >= 3 else { throw HelperError("原生测试需要两张本机商品图片") }
    if #available(macOS 14.0, *), CommandLine.arguments.count >= 4 {
        let cup = try productImageDataAtPath(CommandLine.arguments[3])
        func checkCup(_ bytes: Data) throws {
            let result = try locateProductSubject(bytes)
            guard let box = result["subject"] as? [String: CGFloat],
                  let x = box["x"], let y = box["y"], let width = box["width"], let height = box["height"] else { throw HelperError("真实 SKU 未定位到商品主体") }
            try productSearchCheck(x > 0.20 && x < 0.35 && y > 0.20 && y < 0.35 && width > 0.4 && width < 0.6 && height > 0.5 && height < 0.7,
                "主体范围必须覆盖完整杯子并排除顶部标题，低画质碎片不得只保留半个杯子")
        }
        try checkCup(cup)
        let compressed = NSBitmapImageRep(cgImage: try imageFrom(cup)).representation(using: .jpeg, properties: [.compressionFactor: 0.35])!
        try checkCup(compressed)
        try productSearchRejects("主体 HTTP 不得读取外部路径或 URL") { _ = try locateProductSubjectJSON(["image": "file:///private/test.jpg"]) }
        try productSearchRejects("主体 HTTP 必须拒绝无效图像") { _ = try locateProductSubjectJSON(["image": "data:image/jpeg;base64,YmFk"]) }
    }
    let firstPath = CommandLine.arguments[1], secondPath = CommandLine.arguments[2]
    let first = try productImageDataAtPath(firstPath), second = try productImageDataAtPath(secondPath)
    let cache = ProductImageIndex(capacity: 2)
    let indexed = try cache.index([ProductImageReference(id: "fixture_a", image: first), ProductImageReference(id: "fixture_b", image: second)])
    try productSearchCheck(indexed == ["fixture_a", "fixture_b"], "索引必须返回本批全部 ID")
    let matches = try cache.match(first, referenceIDs: ["fixture_b", "missing_id", "fixture_a"])
    let rows = try productSearchRows(matches)
    try productSearchCheck(rows.count == 2, "匹配必须包含完整参考排序")
    try productSearchCheck(matches["missing"] as? [String] == ["missing_id"], "缺失的参考 ID 必须单独返回")
    try productSearchCheck(rows.map { $0.1 } == rows.map { $0.1 }.sorted(), "Vision 距离必须升序排列")
    guard let selfDistance = rows.first(where: { $0.0 == "fixture_a" })?.1 else { throw HelperError("缺少原图匹配结果") }
    try productSearchCheck(selfDistance < 0.00001, "同一真实图片的特征距离必须为零")

    // A failed batch may neither install new entries nor overwrite old ones.
    try productSearchRejects("无效图片批次必须失败") {
        _ = try cache.index([ProductImageReference(id: "new_entry", image: first), ProductImageReference(id: "broken", image: Data("not an image".utf8))])
    }
    let afterBadInsert = try cache.match(first, referenceIDs: ["fixture_a", "fixture_b", "new_entry", "broken"])
    try productSearchCheck(afterBadInsert["missing"] as? [String] == ["new_entry", "broken"], "失败批次不得半提交或驱逐旧参考")
    try productSearchRejects("失败批次不得替换旧特征") {
        _ = try cache.index([ProductImageReference(id: "fixture_a", image: second), ProductImageReference(id: "broken", image: Data())])
    }
    let afterBadReplace = try productSearchRows(cache.match(first, referenceIDs: ["fixture_a"]))
    try productSearchCheck(afterBadReplace.first?.1 == selfDistance, "失败批次改变了旧参考特征")

    _ = try cache.match(first, referenceIDs: ["fixture_a"])
    _ = try cache.index([ProductImageReference(id: "fixture_c", image: first)])
    let afterEviction = try cache.match(first, referenceIDs: ["fixture_a", "fixture_b", "fixture_c"])
    try productSearchCheck(afterEviction["missing"] as? [String] == ["fixture_b"], "LRU 必须保留最近匹配的商品")
    let tiedRows = try productSearchRows(afterEviction)
    try productSearchCheck(tiedRows.map { $0.0 } == ["fixture_a", "fixture_c"], "相等距离应使用固定 ID 次序")

    for invalid in [["same", "same"], ["../path"], ["中文"], [""], [String(repeating: "a", count: 129)]] {
        try productSearchRejects("无效或重复 ID 必须拒绝") { try validateProductReferenceIDs(invalid, maximum: maximumProductFeatures) }
    }
    try validateProductReferenceIDs(["sha256:0123-ABC_def.9"], maximum: maximumProductFeatures)
    try productSearchRejects("索引批次不得超过 12 张") {
        _ = try cache.index((0..<13).map { ProductImageReference(id: "too_many_\($0)", image: first) })
    }
    try productSearchRejects("匹配 ID 不得超过 10000 个") {
        _ = try cache.match(Data(), referenceIDs: (0..<10001).map { "many_\($0)" })
    }
    try productSearchRejects("匹配重复 ID 必须拒绝") { _ = try cache.match(Data(), referenceIDs: ["same", "same"]) }

    // Exercise the exact JSON/data-URL endpoint adapters as well as the cache.
    let png = NSBitmapImageRep(cgImage: try imageFrom(first)).representation(using: .png, properties: [:])!
    let dataURL = "data:image/png;base64," + png.base64EncodedString()
    let badImageURL = "data:image/png;base64," + Data("not an image".utf8).base64EncodedString()
    try productSearchRejects("HTTP 索引无效图片必须原子拒绝") {
        _ = try indexProductImages(["references": [["id": "http_new", "image": dataURL], ["id": "http_broken", "image": badImageURL]]])
    }
    let missingHTTP = try matchProductImage(["image": dataURL, "referenceIds": ["http_new", "http_broken"]])
    try productSearchCheck(missingHTTP["missing"] as? [String] == ["http_new", "http_broken"], "HTTP 错误批次不得半提交")
    let indexedHTTP = try indexProductImages(["references": [["id": "http_a", "image": dataURL]]])
    try productSearchCheck(indexedHTTP["indexed"] as? [String] == ["http_a"], "HTTP 索引返回格式错误")
    let rowsHTTP = try productSearchRows(matchProductImage(["image": dataURL, "referenceIds": ["http_a"]]))
    try productSearchCheck(rowsHTTP.first?.1 ?? 1 < 0.00001, "HTTP 图片索引和查询必须共用特征提取流程")
    try productSearchRejects("HTTP 必须拒绝外部图片 URL") {
        _ = try matchProductImage(["image": "https://example.invalid/image.png", "referenceIds": ["http_a"]])
    }

    let availability = try availableProductImages(["referenceIds": ["not_indexed", "http_a"]])
    try productSearchCheck(availability["indexed"] as? [String] == ["http_a"] && availability["missing"] as? [String] == ["not_indexed"], "available 必须返回已存和缺失 ID")
    let largeAvailability = try cache.available((0..<10000).map { "available_\($0)" })
    try productSearchCheck((largeAvailability["missing"] as? [String])?.count == 10000, "图库查询必须允许 10000 张参考")
    try productSearchRejects("available 不得超过 10000 个 ID") { _ = try cache.available((0..<10001).map { "many_\($0)" }) }
    try productSearchRejects("available 必须拒绝重复 ID") { _ = try cache.available(["same", "same"]) }

    // Raw WebP thumbnail bytes and their content digest are used unchanged by
    // both the HTTP adapters and explicit local cache preheating.
    let firstID = productImageDigest(first), secondID = productImageDigest(second), thirdID = productImageDigest(png)
    try productSearchCheck(firstID != secondID && firstID != thirdID, "原生测试需要字节不同的参考图片")
    let rawURL = "data:image/webp;base64," + first.base64EncodedString()
    let decodedRaw = try productDataFromImageURL(rawURL)
    try productSearchCheck(decodedRaw == first, "WebP 数据 URL 不得改变原始缩略图字节")
    _ = try indexProductImages(["references": [["id": firstID, "image": rawURL]]])
    let rawRows = try productSearchRows(matchProductImage(["image": rawURL, "referenceIds": [firstID]]))
    try productSearchCheck(rawRows.first?.1 ?? 1 < 0.00001, "原始 WebP 索引和查询必须可比较")

    let diskRoot = FileManager.default.temporaryDirectory.appendingPathComponent("logo-product-feature-tests-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: diskRoot) }
    let cacheDirectory = diskRoot.appendingPathComponent("restart", isDirectory: true)
    let persistent = ProductImageIndex(capacity: 2, directory: cacheDirectory)
    _ = try persistent.index([ProductImageReference(id: firstID, image: first), ProductImageReference(id: secondID, image: second)])
    _ = try persistent.match(first, referenceIDs: [firstID])
    _ = try persistent.index([ProductImageReference(id: thirdID, image: png)])
    let restarted = ProductImageIndex(capacity: 2, directory: cacheDirectory)
    let restartedAvailable = try restarted.available([firstID, secondID, thirdID])
    try productSearchCheck(restartedAvailable["indexed"] as? [String] == [firstID, thirdID], "重启后必须恢复已归档参考和 LRU 淘汰结果")
    try productSearchCheck(restartedAvailable["missing"] as? [String] == [secondID], "磁盘缓存不得恢复已淘汰参考")
    let restoredRows = try productSearchRows(restarted.match(first, referenceIDs: [firstID]))
    try productSearchCheck(restoredRows.first?.1 ?? 1 < 0.00001, "安全归档往返不得改变真实图片的特征距离")
    let diskFiles = try FileManager.default.contentsOfDirectory(atPath: cacheDirectory.path)
    try productSearchCheck(Set(diskFiles) == Set(["manifest.json", firstID + ".feature", thirdID + ".feature"]), "缓存只能保存内容 hash 特征和 manifest，不得保存原图或 query")
    let directoryMode = try FileManager.default.attributesOfItem(atPath: cacheDirectory.path)[.posixPermissions] as! NSNumber
    let archiveMode = try FileManager.default.attributesOfItem(atPath: cacheDirectory.appendingPathComponent(firstID + ".feature").path)[.posixPermissions] as! NSNumber
    try productSearchCheck(directoryMode.intValue & 0o777 == 0o700 && archiveMode.intValue & 0o777 == 0o600, "特征缓存权限必须为 0700/0600")

    let legacyDirectory = diskRoot.appendingPathComponent("legacy", isDirectory: true)
    let legacyCache = ProductImageIndex(directory: legacyDirectory)
    let wrongHash = String(repeating: "0", count: 64)
    _ = try legacyCache.index([ProductImageReference(id: "legacy_ascii", image: first), ProductImageReference(id: wrongHash, image: first)])
    let legacyLive = try legacyCache.available(["legacy_ascii", wrongHash])
    try productSearchCheck((legacyLive["indexed"] as? [String])?.count == 2, "旧 ASCII ID 和旧 dataURL hash 必须保持内存兼容")
    let legacyRestored = try ProductImageIndex(directory: legacyDirectory).available(["legacy_ascii", wrongHash])
    try productSearchCheck((legacyRestored["missing"] as? [String])?.count == 2, "内容 hash 不匹配的特征不得落盘")

    let corruptDirectory = diskRoot.appendingPathComponent("corrupt", isDirectory: true)
    _ = try ProductImageIndex(directory: corruptDirectory).index([ProductImageReference(id: firstID, image: first)])
    let archiveURL = corruptDirectory.appendingPathComponent(firstID + ".feature")
    let originalArchive = try Data(contentsOf: archiveURL)
    try Data("not a secure archive".utf8).write(to: archiveURL)
    let corrupt = try ProductImageIndex(directory: corruptDirectory).available([firstID])
    try productSearchCheck(corrupt["missing"] as? [String] == [firstID], "损坏的归档必须被视为缺失")
    let wrongClass = try NSKeyedArchiver.archivedData(withRootObject: NSString(string: "not a Vision feature"), requiringSecureCoding: true)
    try wrongClass.write(to: archiveURL)
    let rejectedClass = try ProductImageIndex(directory: corruptDirectory).available([firstID])
    try productSearchCheck(rejectedClass["missing"] as? [String] == [firstID], "安全解档必须拒绝白名单外的 root class")
    try Data(repeating: 0, count: 128 * 1024 + 1).write(to: archiveURL)
    let oversized = try ProductImageIndex(directory: corruptDirectory).available([firstID])
    try productSearchCheck(oversized["missing"] as? [String] == [firstID], "大于 128KiB 的归档不得解码")
    try originalArchive.write(to: archiveURL)
    let manifestURL = corruptDirectory.appendingPathComponent("manifest.json")
    var manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: manifestURL)) as! [String: Any]
    manifest["revision"] = 2
    try JSONSerialization.data(withJSONObject: manifest).write(to: manifestURL)
    let wrongRevision = try ProductImageIndex(directory: corruptDirectory).available([firstID])
    try productSearchCheck(wrongRevision["missing"] as? [String] == [firstID], "不同特征版本的缓存必须失效")

    let warmDirectory = diskRoot.appendingPathComponent("preheat", isDirectory: true)
    let preheatRequest: [String: Any] = ["references": [["id": firstID, "path": firstPath], ["id": secondID, "path": secondPath]]]
    let warmed = try preheatProductsFromPaths(preheatRequest, directory: warmDirectory)
    try productSearchCheck(warmed["created"] as? Int == 2 && warmed["cached"] as? Int == 0, "预热 CLI 必须实际保存原始图片的特征")
    let warmAgain = try preheatProductsFromPaths(["references": [["id": firstID, "path": "/not-read/cache-hit-a"], ["id": secondID, "path": "/not-read/cache-hit-b"]]], directory: warmDirectory)
    try productSearchCheck(warmAgain["created"] as? Int == 0 && warmAgain["cached"] as? Int == 2, "预热恢复后不得再次解码或计算已有参考")
    try productSearchRejects("预热 CLI 必须拒绝 SHA-256 不匹配的批次") {
        _ = try preheatProductsFromPaths(["references": [["id": wrongHash, "path": firstPath]]], directory: warmDirectory)
    }

    let cli = try searchProductsFromPaths(["references": [["id": "cli_a", "path": firstPath], ["id": "cli_b", "path": secondPath]], "query": firstPath])
    let cliRows = try productSearchRows(cli)
    try productSearchCheck(cliRows.count == 2 && cliRows.first?.1 ?? 1 < 0.00001, "本机路径 CLI 必须共用实际匹配流程")
    try printJSON(["ok": true, "version": helperVersion, "revision": 1, "crop": "scaleFit", "selfDistance": selfDistance,
                   "fullRank": true, "missingIDs": true, "atomicBatch": true, "lru": true,
                   "idValidation": true, "httpAdapters": true, "localPathCLI": true, "available10000": true,
                   "secureArchiveRestart": true, "hashOnlyPersistence": true, "corruptArchiveRejected": true,
                   "preheatCLI": true, "realSkuSubject": true, "pasteboardTouched": false])
} catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
