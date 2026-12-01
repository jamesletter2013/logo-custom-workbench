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
        try productSearchRejects("无效或重复 ID 必须拒绝") { try validateProductReferenceIDs(invalid, maximum: 2000) }
    }
    try validateProductReferenceIDs(["sha256:0123-ABC_def.9"], maximum: 2000)
    try productSearchRejects("索引批次不得超过 12 张") {
        _ = try cache.index((0..<13).map { ProductImageReference(id: "too_many_\($0)", image: first) })
    }
    try productSearchRejects("匹配 ID 不得超过 2000 个") {
        _ = try cache.match(Data(), referenceIDs: (0..<2001).map { "many_\($0)" })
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

    let cli = try searchProductsFromPaths(["references": [["id": "cli_a", "path": firstPath], ["id": "cli_b", "path": secondPath]], "query": firstPath])
    let cliRows = try productSearchRows(cli)
    try productSearchCheck(cliRows.count == 2 && cliRows.first?.1 ?? 1 < 0.00001, "本机路径 CLI 必须共用实际匹配流程")
    try printJSON(["ok": true, "version": helperVersion, "revision": 1, "crop": "scaleFit", "selfDistance": selfDistance,
                   "fullRank": true, "missingIDs": true, "atomicBatch": true, "lru": true,
                   "idValidation": true, "httpAdapters": true, "localPathCLI": true, "pasteboardTouched": false])
} catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
