import AppKit
import Vision
import Network
import ImageIO
import Foundation
import CryptoKit
import CoreVideo
import ApplicationServices

let allowedOrigins: Set<String> = [
    "https://logo-custom-studio-1129.jamesletter2013.chatgpt.site",
    "http://127.0.0.1:8768", "http://localhost:8768"
]
let port: UInt16 = 47831
let maximumBody = 24 * 1024 * 1024
let helperVersion = "1.5.4"
let helperCapabilities = ["order-text-and-files", "logo-plt-filename", "product-image-search", "product-image-cache", "rich-order-text-and-files", "user-staged-paste"] + { () -> [String] in
    if #available(macOS 14.0, *) { return ["product-image-subject"] }
    return []
}()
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
        throw HelperError("图片尺寸过大或格式无效，请缩小图片后重试")
    }
    return image
}

func dataFromImageURL(_ value: String) throws -> Data {
    guard let comma = value.firstIndex(of: ","),
          ["data:image/png;base64", "data:image/jpeg;base64", "data:image/jpg;base64", "data:image/webp;base64"].contains(String(value[..<comma]).lowercased()),
          let data = Data(base64Encoded: String(value[value.index(after: comma)...])) else {
        throw HelperError("请粘贴或选择 PNG、JPG 或 WebP 图片")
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

struct ProductImageReference {
    let id: String
    let image: Data
}

func validateProductReferenceIDs(_ ids: [String], maximum: Int) throws {
    guard ids.count <= maximum else { throw HelperError("商品参考图片数量超出限制") }
    var seen = Set<String>()
    for id in ids {
        guard !id.isEmpty, id.utf8.count <= 128,
              id.utf8.allSatisfy({ byte in
                  (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) ||
                      byte == 45 || byte == 46 || byte == 58 || byte == 95
              }), seen.insert(id).inserted else {
            throw HelperError("商品图片 ID 无效或重复")
        }
    }
}

func productFeaturePrint(_ data: Data) throws -> VNFeaturePrintObservation {
    let image = try imageFrom(data)
    let request = VNGenerateImageFeaturePrintRequest()
    // Revision 1 works on every supported macOS release. Both indexing and
    // queries must use the same revision and retain the complete product.
    request.revision = VNGenerateImageFeaturePrintRequestRevision1
    request.imageCropAndScaleOption = .scaleFit
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    guard let observation = request.results?.first else { throw HelperError("未能提取商品图片特征，请换一张清晰商品图") }
    return observation
}

let maximumProductFeatures = 10000

func persistentProductID(_ id: String) -> Bool {
    id.utf8.count == 64 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

func productImageDigest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func productDataFromImageURL(_ value: String) throws -> Data {
    if value.hasPrefix("data:image/webp;base64,"), let comma = value.firstIndex(of: ","),
       let data = Data(base64Encoded: String(value[value.index(after: comma)...])) { return data }
    return try dataFromImageURL(value)
}

// Bounds use top-left normalized coordinates, matching Canvas drawImage and
// the catalogue descriptor builder. No query image, mask or path is persisted.
struct ProductSubjectBox {
    var rect: CGRect
    let area: Int
    let instance: Int
}

func mergeProductSubjectRegions(_ regions: [ProductSubjectBox]) -> CGRect? {
    let ordered = regions.sorted { $0.area == $1.area ? $0.instance < $1.instance : $0.area > $1.area }
    guard let seed = ordered.first else { return nil }
    var bounds = seed.rect
    // Compression can split one patterned item into two foreground instances.
    // Join substantial vertically aligned fragments; unrelated side-by-side
    // props and small captions do not extend the selected product region.
    for region in ordered.dropFirst() {
        let other = region.rect
        let overlap = max(0, min(bounds.maxX, other.maxX) - max(bounds.minX, other.minX))
        let gap = max(0, max(bounds.minY, other.minY) - min(bounds.maxY, other.maxY))
        if Double(region.area) >= Double(seed.area) * 0.25 &&
            overlap >= min(bounds.width, other.width) * 0.7 && gap <= max(bounds.height, other.height) * 0.22 {
            bounds = bounds.union(other)
        }
    }
    let px = min(0.03, bounds.width * 0.04), py = min(0.03, bounds.height * 0.04)
    let padded = bounds.insetBy(dx: -px, dy: -py).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
    return padded.width > 0 && padded.height > 0 ? padded : nil
}

func locateProductSubject(_ data: Data) throws -> [String: Any] {
    _ = try imageFrom(data) // Apply the shared input size/format limits first.
    guard #available(macOS 14.0, *) else { throw HelperError("商品主体识别需要 macOS 14 或更新版本") }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 768,
            kCGImageSourceCreateThumbnailWithTransform: true
          ] as CFDictionary) else { throw HelperError("未能读取商品主体图片") }
    let request = VNGenerateForegroundInstanceMaskRequest()
    try VNImageRequestHandler(cgImage: image).perform([request])
    guard let observation = request.results?.first else { return ["subject": NSNull(), "method": "vision-foreground-v1"] }
    let mask = observation.instanceMask
    guard CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent8,
          CVPixelBufferLockBaseAddress(mask, .readOnly) == kCVReturnSuccess else { throw HelperError("商品主体蒙版格式无效") }
    defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(mask) else { throw HelperError("商品主体蒙版为空") }
    let width = CVPixelBufferGetWidth(mask), height = CVPixelBufferGetHeight(mask), stride = CVPixelBufferGetBytesPerRow(mask)
    var instances: [Int: [Int]] = [:]
    for y in 0..<height { for x in 0..<width {
        let id = Int(base.advanced(by: y * stride + x).assumingMemoryBound(to: UInt8.self).pointee)
        if id > 0 {
            let old = instances[id] ?? [width, height, 0, 0, 0]
            instances[id] = [min(old[0], x), min(old[1], y), max(old[2], x + 1), max(old[3], y + 1), old[4] + 1]
        }
    }}
    let regions = instances.map { id, b in ProductSubjectBox(rect: CGRect(
        x: Double(b[0]) / Double(width), y: Double(b[1]) / Double(height),
        width: Double(b[2] - b[0]) / Double(width), height: Double(b[3] - b[1]) / Double(height)), area: b[4], instance: id) }
    guard let box = mergeProductSubjectRegions(regions) else { return ["subject": NSNull(), "method": "vision-foreground-v1"] }
    return ["subject": ["x": box.minX, "y": box.minY, "width": box.width, "height": box.height], "method": "vision-foreground-v1"]
}

func locateProductSubjectJSON(_ json: [String: Any]) throws -> [String: Any] {
    guard let image = json["image"] as? String else { throw HelperError("请提供商品主体图片") }
    return try locateProductSubject(productDataFromImageURL(image))
}

// Explicit local paths are accepted only by the offline CLI, never HTTP.
func locateProductSubjectsFromPaths(_ json: [String: Any]) throws -> [String: Any] {
    guard let rows = json["references"] as? [[String: Any]], rows.count <= maximumProductFeatures else { throw HelperError("请提供最多 10000 张本机商品图片") }
    var subjects: [[String: Any]] = []
    var seen = Set<String>()
    for row in rows {
        guard let id = row["id"] as? String, !id.isEmpty, id.utf8.count <= 1024, seen.insert(id).inserted,
              let path = row["path"] as? String else { throw HelperError("商品主体图片缺少或重复编号、本机路径") }
        try autoreleasepool {
            var result = try locateProductSubject(productImageDataAtPath(path)); result["id"] = id
            subjects.append(result)
        }
    }
    return ["subjects": subjects]
}

func defaultProductFeatureCacheDirectory() -> URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("LogoStudioProductFeatures", isDirectory: true)
        .appendingPathComponent("revision-1-scale-fit-v1", isDirectory: true)
}

struct ProductFeatureManifestEntry: Codable {
    let id: String
    let lastUsed: UInt64
}

private struct ProductFeatureManifest: Codable {
    let schema: String
    let revision: UInt
    let crop: String
    let digest: String
    let entries: [ProductFeatureManifestEntry]
}

// Persistent references contain only a content-hash ID and a securely archived
// Vision observation. Uploaded/query pixels, URLs, product names and orders are
// never stored. A different feature revision/crop uses a separate namespace.
final class ProductFeatureDiskStore {
    private let directory: URL
    private let maximumArchive = 128 * 1024
    private let maximumManifest = 4 * 1024 * 1024
    private let maximumTotalBytes = 128 * 1024 * 1024
    private var archiveSizes: [String: Int] = [:]

    init(directory: URL) throws {
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let values = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard values.isDirectory == true, values.isSymbolicLink != true else { throw HelperError("商品特征缓存目录无效") }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        var excluded = URLResourceValues(); excluded.isExcludedFromBackup = true
        var cacheURL = directory
        try? cacheURL.setResourceValues(excluded)
    }

    private var manifestURL: URL { directory.appendingPathComponent("manifest.json") }
    private func archiveURL(_ id: String) -> URL { directory.appendingPathComponent(id + ".feature") }

    private func boundedData(_ url: URL, maximum: Int) throws -> Data {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, size > 0, size <= maximum else { throw HelperError("商品特征缓存文件无效或过大") }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = file.readData(ofLength: maximum + 1)
        guard data.count <= maximum else { throw HelperError("商品特征缓存文件过大") }
        return data
    }

    private func validFeature(_ feature: VNFeaturePrintObservation) -> Bool {
        feature.requestRevision == VNGenerateImageFeaturePrintRequestRevision1 && feature.elementType == .float &&
            feature.elementCount == 2048 && feature.data.count == 8192
    }

    func archive(_ feature: VNFeaturePrintObservation) throws -> Data {
        guard validFeature(feature) else { throw HelperError("商品图片特征版本无效") }
        let data = try NSKeyedArchiver.archivedData(withRootObject: feature, requiringSecureCoding: true)
        guard data.count <= maximumArchive else { throw HelperError("商品图片特征归档过大") }
        return data
    }

    func restore(capacity: Int) -> [(id: String, feature: VNFeaturePrintObservation, lastUsed: UInt64)] {
        archiveSizes.removeAll()
        var restored: [(id: String, feature: VNFeaturePrintObservation, lastUsed: UInt64)] = []
        if let data = try? boundedData(manifestURL, maximum: maximumManifest),
           let manifest = try? JSONDecoder().decode(ProductFeatureManifest.self, from: data),
           manifest.schema == "logo-studio-product-features/1", manifest.revision == 1, manifest.crop == "scaleFit",
           manifest.digest == "sha256-image-bytes",
           manifest.entries.count <= maximumProductFeatures,
           Set(manifest.entries.map { $0.id }).count == manifest.entries.count,
           manifest.entries.allSatisfy({ persistentProductID($0.id) }) {
            var totalBytes = 0
            let recent = manifest.entries.sorted { $0.lastUsed == $1.lastUsed ? $0.id < $1.id : $0.lastUsed > $1.lastUsed }
            for entry in recent {
                if restored.count >= min(capacity, maximumProductFeatures) { break }
                guard let archive = try? boundedData(archiveURL(entry.id), maximum: maximumArchive),
                      totalBytes + archive.count <= maximumTotalBytes,
                      let feature = try? NSKeyedUnarchiver.unarchivedObject(ofClass: VNFeaturePrintObservation.self, from: archive),
                      validFeature(feature) else { continue }
                restored.append((entry.id, feature, entry.lastUsed))
                archiveSizes[entry.id] = archive.count
                totalBytes += archive.count
            }
        }
        removeOrphans(keeping: Set(archiveSizes.keys))
        return restored
    }

    private func removeOrphans(keeping ids: Set<String>) {
        // Atomic writes can leave an unreferenced feature after a crash. Clean
        // only this cache's own hash-named files, never arbitrary local files.
        guard let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil,
                                                        options: [.skipsSubdirectoryDescendants]) else { return }
        while let url = files.nextObject() as? URL {
            guard url.pathExtension == "feature", persistentProductID(url.deletingPathExtension().lastPathComponent),
                  !ids.contains(url.deletingPathExtension().lastPathComponent) else { continue }
            try? FileManager.default.removeItem(at: url)
        }
    }

    func persist(_ entries: [ProductFeatureManifestEntry], archives: [String: Data]) throws {
        for (id, data) in archives where persistentProductID(id) {
            guard data.count <= maximumArchive else { throw HelperError("商品图片特征归档过大") }
            let url = archiveURL(id)
            try data.write(to: url, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            archiveSizes[id] = data.count
        }
        var bytes = 0
        let recent = entries.filter { persistentProductID($0.id) && archiveSizes[$0.id] != nil }
            .sorted { $0.lastUsed == $1.lastUsed ? $0.id < $1.id : $0.lastUsed > $1.lastUsed }
        var retained: [ProductFeatureManifestEntry] = []
        for entry in recent.prefix(maximumProductFeatures) {
            let size = archiveSizes[entry.id]!
            if bytes + size <= maximumTotalBytes { retained.append(entry); bytes += size }
        }
        let manifest = ProductFeatureManifest(schema: "logo-studio-product-features/1", revision: 1, crop: "scaleFit", digest: "sha256-image-bytes", entries: retained)
        let data = try JSONEncoder().encode(manifest)
        guard data.count <= maximumManifest else { throw HelperError("商品特征缓存目录过大") }
        try data.write(to: manifestURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestURL.path)
        let kept = Set(retained.map { $0.id })
        for id in Array(archiveSizes.keys) where !kept.contains(id) {
            try? FileManager.default.removeItem(at: archiveURL(id))
            archiveSizes.removeValue(forKey: id)
        }
    }
}

// All HTTP callers run on workQueue. CLI/tests use a single synchronous caller;
// no source image leaves this process or is written to disk. Only hash-keyed
// reference feature prints may use the optional bounded local cache.
final class ProductImageIndex {
    private struct Entry {
        let feature: VNFeaturePrintObservation
        var lastUsed: UInt64
        let persistent: Bool
    }
    private var entries: [String: Entry] = [:]
    private var clock: UInt64 = 0
    private let capacity: Int
    private let diskStore: ProductFeatureDiskStore?

    init(capacity: Int = maximumProductFeatures, directory: URL? = nil) {
        self.capacity = min(maximumProductFeatures, max(1, capacity))
        diskStore = directory.flatMap { try? ProductFeatureDiskStore(directory: $0) }
        if let diskStore {
            let restored = diskStore.restore(capacity: self.capacity)
                .sorted { $0.lastUsed == $1.lastUsed ? $0.id < $1.id : $0.lastUsed < $1.lastUsed }
            // Rebase persisted counters instead of trusting UInt64 values from
            // disk. This also keeps LRU ordering stable across helper restarts.
            for entry in restored {
                clock &+= 1
                entries[entry.id] = Entry(feature: entry.feature, lastUsed: clock, persistent: true)
            }
        }
    }

    private func persist(archives: [String: Data] = [:]) {
        // Disk caches are best-effort. A full/read-only disk must not stop
        // in-memory product lookup, OCR or clipboard handoff.
        try? diskStore?.persist(entries.filter { $0.value.persistent }.map { ProductFeatureManifestEntry(id: $0.key, lastUsed: $0.value.lastUsed) }, archives: archives)
    }

    func available(_ referenceIDs: [String]) throws -> [String: Any] {
        try validateProductReferenceIDs(referenceIDs, maximum: maximumProductFeatures)
        return ["indexed": referenceIDs.filter { entries[$0] != nil }, "missing": referenceIDs.filter { entries[$0] == nil }]
    }

    func index(_ references: [ProductImageReference]) throws -> [String] {
        let ids = references.map { $0.id }
        try validateProductReferenceIDs(ids, maximum: 12)
        // Generate every observation first. A bad image in a batch must never
        // install earlier entries, replace existing ones or cause LRU eviction.
        let prepared = try references.map { reference -> (String, VNFeaturePrintObservation, Data?, Bool) in
            try autoreleasepool {
                let feature = try productFeaturePrint(reference.image)
                // Legacy callers may use arbitrary IDs or a hash of a data-URL
                // string. Preserve their in-memory search, but persist only an
                // exact hash of the original supplied image bytes.
                let persistent = persistentProductID(reference.id) && productImageDigest(reference.image) == reference.id
                let archive = persistent ? try diskStore?.archive(feature) : nil
                return (reference.id, feature, archive, persistent)
            }
        }
        var archives: [String: Data] = [:]
        for (id, feature, archive, persistent) in prepared {
            clock &+= 1
            entries[id] = Entry(feature: feature, lastUsed: clock, persistent: persistent)
            if let archive { archives[id] = archive }
        }
        while entries.count > capacity {
            guard let oldest = entries.min(by: { $0.value.lastUsed < $1.value.lastUsed })?.key else { break }
            entries.removeValue(forKey: oldest)
        }
        persist(archives: archives.filter { entries[$0.key] != nil })
        return ids
    }

    func match(_ image: Data, referenceIDs: [String]) throws -> [String: Any] {
        try validateProductReferenceIDs(referenceIDs, maximum: maximumProductFeatures)
        let query = try productFeaturePrint(image)
        var matches: [(id: String, distance: Float)] = []
        var missing: [String] = []
        for id in referenceIDs {
            guard let entry = entries[id] else { missing.append(id); continue }
            var distance: Float = 0
            try query.computeDistance(&distance, to: entry.feature)
            guard distance.isFinite, distance >= 0 else { throw HelperError("商品图片相似距离无效，请重新建立参考图库") }
            matches.append((id, distance))
        }
        // A raw Vision distance is a ranking measure, never a confidence or
        // probability. Include the complete rank and resolve ties consistently.
        matches.sort { $0.distance == $1.distance ? $0.id < $1.id : $0.distance < $1.distance }
        for match in matches {
            clock &+= 1
            entries[match.id]?.lastUsed = clock
        }
        persist()
        return ["matches": matches.map { ["id": $0.id, "distance": Double($0.distance)] as [String: Any] }, "missing": missing]
    }
}

var productImages = ProductImageIndex()

func indexProductImages(_ json: [String: Any]) throws -> [String: Any] {
    guard let references = json["references"] as? [[String: Any]], references.count <= 12 else {
        throw HelperError("请每批提供最多 12 张商品参考图片")
    }
    let fields = try references.map { reference -> (String, String) in
        guard let id = reference["id"] as? String, let image = reference["image"] as? String else {
            throw HelperError("商品参考图片缺少 ID 或图片")
        }
        return (id, image)
    }
    try validateProductReferenceIDs(fields.map { $0.0 }, maximum: 12)
    let decoded = try fields.map { ProductImageReference(id: $0.0, image: try productDataFromImageURL($0.1)) }
    return ["indexed": try productImages.index(decoded)]
}

func matchProductImage(_ json: [String: Any]) throws -> [String: Any] {
    guard let image = json["image"] as? String, let ids = json["referenceIds"] as? [String] else {
        throw HelperError("请选择商品图片并提供参考图库 ID")
    }
    try validateProductReferenceIDs(ids, maximum: maximumProductFeatures)
    return try productImages.match(productDataFromImageURL(image), referenceIDs: ids)
}

func availableProductImages(_ json: [String: Any]) throws -> [String: Any] {
    guard let ids = json["referenceIds"] as? [String] else { throw HelperError("请提供参考图库 ID") }
    return try productImages.available(ids)
}

func productImageDataAtPath(_ path: String) throws -> Data {
    guard !path.isEmpty else { throw HelperError("缺少本机商品图片路径") }
    let url = URL(fileURLWithPath: path)
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    guard let size = attributes[.size] as? NSNumber, size.int64Value <= 18 * 1024 * 1024 else {
        throw HelperError("商品图片文件过大")
    }
    return try Data(contentsOf: url, options: .mappedIfSafe)
}

func searchProductsFromPaths(_ json: [String: Any]) throws -> [String: Any] {
    guard let references = json["references"] as? [[String: Any]], references.count <= maximumProductFeatures,
          let query = json["query"] as? String else { throw HelperError("请提供商品参考图片路径和查询图片路径") }
    let fields = try references.map { reference -> (id: String, path: String) in
        guard let id = reference["id"] as? String, let path = reference["path"] as? String else {
            throw HelperError("商品参考图片缺少 ID 或本机路径")
        }
        return (id, path)
    }
    try validateProductReferenceIDs(fields.map { $0.id }, maximum: maximumProductFeatures)
    let index = ProductImageIndex()
    for start in stride(from: 0, to: fields.count, by: 12) {
        let batch = try fields[start..<min(start + 12, fields.count)].map {
            ProductImageReference(id: $0.id, image: try productImageDataAtPath($0.path))
        }
        _ = try index.index(batch)
    }
    return try index.match(productImageDataAtPath(query), referenceIDs: fields.map { $0.id })
}

func preheatProductsFromPaths(_ json: [String: Any], directory overrideDirectory: URL? = nil) throws -> [String: Any] {
    guard let references = json["references"] as? [[String: Any]], references.count <= maximumProductFeatures else {
        throw HelperError("请提供最多 10000 张商品参考图片路径")
    }
    let fields = try references.map { reference -> (id: String, path: String) in
        guard let id = reference["id"] as? String, let path = reference["path"] as? String,
              persistentProductID(id) else { throw HelperError("预热图库必须使用图片原始字节的 SHA-256 ID 和本机路径") }
        return (id, path)
    }
    try validateProductReferenceIDs(fields.map { $0.id }, maximum: maximumProductFeatures)
    let directory = overrideDirectory ?? defaultProductFeatureCacheDirectory()
    _ = try ProductFeatureDiskStore(directory: directory)
    let index = ProductImageIndex(directory: directory)
    let available = try index.available(fields.map { $0.id })
    let cached = Set(available["indexed"] as! [String])
    let missing = fields.filter { !cached.contains($0.id) }
    for start in stride(from: 0, to: missing.count, by: 12) {
        let batch = try missing[start..<min(start + 12, missing.count)].map { entry -> ProductImageReference in
            let data = try productImageDataAtPath(entry.path)
            guard productImageDigest(data) == entry.id else { throw HelperError("商品参考图片字节与 SHA-256 ID 不一致，预热批次未写入") }
            return ProductImageReference(id: entry.id, image: data)
        }
        _ = try index.index(batch)
    }
    // Interactive search can use a best-effort cache; explicit preheating must
    // confirm durability so a disk failure is never reported as a saved index.
    let confirmed = try ProductImageIndex(directory: directory).available(fields.map { $0.id })
    guard (confirmed["missing"] as? [String])?.isEmpty == true else { throw HelperError("商品特征未能完整写入本机缓存，请检查磁盘空间与目录权限") }
    return ["indexed": fields.map { $0.id }, "cached": cached.count, "created": missing.count]
}

func safeName(_ value: String) -> String {
    let disallowed = CharacterSet(charactersIn: "/\\:*?\"<>|\n\r\t").union(.controlCharacters)
    let result = value.components(separatedBy: disallowed).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
    return String((result.isEmpty || result == "." || result == ".." ? "定制订单" : result).prefix(65))
}

func safePLTFilename(_ value: String) throws -> String {
    let disallowed = CharacterSet(charactersIn: "/\\:*?\"<>|")
    let scalars = Array(value.unicodeScalars)
    func isWhitespace(_ scalar: Unicode.Scalar) -> Bool {
        let n = scalar.value
        return (0x09...0x0D).contains(n) || n == 0x20 || n == 0xA0 || n == 0x1680 ||
            (0x2000...0x200A).contains(n) || n == 0x2028 || n == 0x2029 || n == 0x202F || n == 0x205F || n == 0x3000 || n == 0xFEFF
    }
    // Match the webpage's control/bidi exclusions while retaining legitimate
    // joiners such as ZWJ in a family-emoji LOGO name.
    let forbiddenScalar = scalars.contains { scalar in
        let n = scalar.value
        return n <= 0x1F || (0x7F...0x9F).contains(n) || (0x202A...0x202E).contains(n) ||
            (0x2066...0x2069).contains(n) || n == 0x2028 || n == 0x2029
    }
    guard value.utf8.count <= 164, value.lowercased().hasSuffix(".plt"),
          scalars.first.map({ !isWhitespace($0) }) == true,
          scalars.last.map({ !isWhitespace($0) }) == true,
          value.rangeOfCharacter(from: disallowed) == nil,
          !forbiddenScalar else {
        throw HelperError("LOGO 的 PLT 文件名无效，请重新生成")
    }
    let stem = String(value.dropLast(4))
    guard !stem.isEmpty, !stem.unicodeScalars.allSatisfy(isWhitespace), stem != ".", stem != "..",
          (value as NSString).lastPathComponent == value else {
        throw HelperError("LOGO 的 PLT 文件名无效，请重新生成")
    }
    return value
}

struct ValidatedHandoff {
    let orderNo: String
    let revision: Int
    let orderText: String
    let pltFilename: String
    let png: Data
    let plt: Data
    let imageWidth: Int
    let imageHeight: Int
}

func validateHandoffPacket(_ packet: [String: Any]) throws -> ValidatedHandoff {
    guard let orderNo = packet["orderNo"] as? String, orderNo.count <= 200,
          let revision = packet["revision"] as? Int, revision > 0,
          let proof = packet["proof"] as? String,
          let plt = packet["plt"] as? String, plt.hasPrefix("IN;"), plt.utf8.count <= 8 * 1024 * 1024 else {
        throw HelperError("交接文件不完整，请重新生成已确认版本")
    }
    let legacy = packet["orderText"] == nil
    guard let orderText = (legacy ? packet["summary"] : packet["orderText"]) as? String,
          orderText.utf8.count <= 60000 else {
        throw HelperError("订单文字无效或过长，请重新复制订单信息")
    }
    let requestedName: String
    if let supplied = packet["pltFilename"] {
        guard let filename = supplied as? String else { throw HelperError("LOGO 的 PLT 文件名无效，请重新生成") }
        requestedName = filename
    } else if legacy { requestedName = "生产轮廓.plt" }
    else { throw HelperError("缺少 LOGO 的 PLT 文件名，请重新生成") }
    let pltFilename = try safePLTFilename(requestedName)
    let png = try dataFromImageURL(proof)
    let image = try imageFrom(png)
    guard image.width > 0 else { throw HelperError("效果图生成失败") }
    return ValidatedHandoff(orderNo: orderNo, revision: revision, orderText: orderText, pltFilename: pltFilename, png: png, plt: Data(plt.utf8), imageWidth: image.width, imageHeight: image.height)
}

struct PreparedHandoff {
    let folder: URL
    let files: [URL]
}

func prepareHandoffFiles(_ packet: ValidatedHandoff, root: URL? = nil) throws -> PreparedHandoff {
    let base = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("LogoStudioHandoff", isDirectory: true)
    let folder = base.appendingPathComponent("\(safeName(packet.orderNo))_V\(packet.revision)_\(UUID().uuidString.prefix(8))", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let files = [folder.appendingPathComponent("效果确认.png"), folder.appendingPathComponent(packet.pltFilename)]
    do {
        try packet.png.write(to: files[0], options: .atomic)
        try packet.plt.write(to: files[1], options: .atomic)
    } catch {
        try? FileManager.default.removeItem(at: folder)
        throw error
    }
    return PreparedHandoff(folder: folder, files: files)
}

func handoffFileItems(_ files: [URL]) -> [NSPasteboardItem] {
    files.map { url in
        let item = NSPasteboardItem()
        item.setString(url.absoluteString, forType: .fileURL)
        return item
    }
}

// One rich document represents the complete selection, while the same first
// item still offers the exact original plain text. Two separate fileURL items
// remain available to applications that only accept file attachments. The RTFD
// embeds the original file bytes; it is not an HTML hyperlink or extra file.
func richHandoffData(_ packet: ValidatedHandoff) throws -> Data {
    let rich = NSMutableAttributedString(string: packet.orderText + "\n", attributes: [.font: NSFont.systemFont(ofSize: 14)])
    for (filename, data) in [("效果确认.png", packet.png), (packet.pltFilename, packet.plt)] {
        let wrapper = FileWrapper(regularFileWithContents: data)
        wrapper.preferredFilename = filename
        let attachment = NSTextAttachment()
        attachment.fileWrapper = wrapper
        if filename == "效果确认.png" {
            let scale = min(1, 600 / Double(packet.imageWidth), 600 / Double(packet.imageHeight))
            attachment.bounds = NSRect(x: 0, y: 0, width: Double(packet.imageWidth) * scale, height: Double(packet.imageHeight) * scale)
        }
        rich.append(NSAttributedString(attachment: attachment))
        rich.append(NSAttributedString(string: "\n"))
    }
    return try rich.data(from: NSRange(location: 0, length: rich.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.rtfd])
}

func copyPacket(_ packet: [String: Any], board: NSPasteboard = .general, root: URL? = nil) throws -> [String: Any] {
    let validated = try validateHandoffPacket(packet)
    let richData = validated.orderText.isEmpty ? nil : try richHandoffData(validated)
    let prepared = try prepareHandoffFiles(validated, root: root)
    do {
        var items: [NSPasteboardItem] = []
        if !validated.orderText.isEmpty {
            let item = NSPasteboardItem()
            item.setString(validated.orderText, forType: .string)
            if let richData { item.setData(richData, forType: .rtfd) }
            items.append(item)
        }
        items.append(contentsOf: handoffFileItems(prepared.files))
        board.clearContents()
        guard board.writeObjects(items) else { throw HelperError("系统剪贴板写入失败，请重试") }
        let stored = board.pasteboardItems ?? []
        let storedFiles = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
        guard stored.count == (validated.orderText.isEmpty ? 2 : 3), storedFiles == prepared.files,
              board.string(forType: .string) == (validated.orderText.isEmpty ? nil : validated.orderText),
              board.data(forType: .rtfd) == richData,
              stored.filter({ $0.string(forType: .fileURL) != nil }).allSatisfy({ $0.string(forType: .string) == nil }) else {
            throw HelperError("系统剪贴板核对失败，请重新复制")
        }
    } catch {
        try? FileManager.default.removeItem(at: prepared.folder)
        throw error
    }
    latestFolder = prepared.folder
    return ["ok": true, "fileCount": prepared.files.count, "files": prepared.files.map { $0.lastPathComponent }, "textCopied": !validated.orderText.isEmpty, "richTextCopied": richData != nil, "folder": prepared.folder.path]
}

// Network requests can prepare a copy. Only a user paste event can start either
// stage in the selected destination.
func prepareUserHandoffCopy(_ packet: [String: Any]) throws -> [String: Any] {
    StagedPasteController.shared.cancel()
    var result = try copyPacket(packet)
    guard packet["stagePaste"] as? Bool == true,
          let text = packet["orderText"] as? String, !text.isEmpty,
          let folder = result["folder"] as? String,
          let names = result["files"] as? [String] else {
        result["stagedPasteStatus"] = "not-needed"
        return result
    }
    guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
        result["stagedPasteStatus"] = "permission-required"
        return result
    }
    let directory = URL(fileURLWithPath: folder, isDirectory: true)
    do {
        let info = try StagedPasteController.shared.arm(orderText: text, files: names.map { directory.appendingPathComponent($0) }, clipboard: .general)
        result["stagedPasteStatus"] = info["stagedPasteStatus"] ?? "ready"
    } catch StagedPasteError.permissionRequired {
        result["stagedPasteStatus"] = "permission-required"
    } catch {
        result["stagedPasteStatus"] = "unavailable"
    }
    return result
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
        guard ["/v1/health", "/v1/recognize", "/v1/copy", "/v1/fill-wecom", "/v1/products/index", "/v1/products/match", "/v1/products/available", "/v1/products/subject"].contains(path) else { respond(404, ["error": "接口不存在"], origin: origin); return true }
        guard headers["transfer-encoding"] == nil, let length = Int(headers["content-length"] ?? "0"), length >= 0, length <= maximumBody else {
            respond(400, ["error": "请求长度无效"], origin: origin); return true
        }
        if method == "OPTIONS" { respond(200, ["ok": true], origin: origin); return true }
        if method == "GET" && path == "/v1/health" {
            finished = true
            DispatchQueue.main.async { [self] in
                send(200, ["name": "logo-studio-order-helper", "protocol": 1, "version": helperVersion, "capabilities": helperCapabilities, "platform": "macOS", "session": session, "stagedPaste": StagedPasteController.shared.status()], origin: origin)
            }
            return true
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
                        do { send(200, try prepareUserHandoffCopy(json), origin: origin) }
                        catch { send(422, ["error": error.localizedDescription], origin: origin) }
                    }
                } else if path == "/v1/fill-wecom" {
                    // Explicitly reject stale tabs. This path cannot activate,
                    // inspect, focus, type in, or send keys to any application.
                    send(422, ["error": "已切换为仅复制模式，请刷新工作台后手动粘贴"], origin: origin)
                } else if path == "/v1/products/subject" {
                    send(200, try locateProductSubjectJSON(json), origin: origin)
                } else if path == "/v1/products/index" {
                    send(200, try indexProductImages(json), origin: origin)
                } else if path == "/v1/products/match" {
                    send(200, try matchProductImage(json), origin: origin)
                } else if path == "/v1/products/available" {
                    send(200, try availableProductImages(json), origin: origin)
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
        menu.addItem(NSMenuItem(title: "设置粘贴权限", action: #selector(openPastePermissions), keyEquivalent: ""))
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "退出助手", action: #selector(quit), keyEquivalent: "q"))
        for entry in menu.items { entry.target = self }
        item.menu = menu
        statusItem = item
        productImages = ProductImageIndex(directory: defaultProductFeatureCacheDirectory())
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
    @objc func openPastePermissions() {
        StagedPasteController.shared.requestPermissions()
    }
    @objc func quit() { NSApp.terminate(nil) }
}

func printJSON(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--staged-paste-check" {
    do { try printJSON(StagedPasteController.diagnostic()) }
    catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--self-test-staged-paste" {
    do { try printJSON(StagedPasteController.selfTest()) }
    catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--product-search" {
    do {
        let input = FileHandle.standardInput.readData(ofLength: maximumBody + 1)
        guard input.count <= maximumBody,
              let json = try JSONSerialization.jsonObject(with: input) as? [String: Any] else { throw HelperError("商品图片查询 JSON 无效或过大") }
        try printJSON(searchProductsFromPaths(json))
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--index-products" {
    do {
        let input = FileHandle.standardInput.readData(ofLength: maximumBody + 1)
        guard input.count <= maximumBody,
              let json = try JSONSerialization.jsonObject(with: input) as? [String: Any] else { throw HelperError("商品图片预热 JSON 无效或过大") }
        try printJSON(preheatProductsFromPaths(json))
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--product-subjects" {
    do {
        let input = FileHandle.standardInput.readData(ofLength: maximumBody + 1)
        guard input.count <= maximumBody, let json = try JSONSerialization.jsonObject(with: input) as? [String: Any] else { throw HelperError("商品主体 JSON 无效或过大") }
        try printJSON(locateProductSubjectsFromPaths(json))
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--recognize" {
    do { try printJSON(recognize(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])))) }
    catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else if CommandLine.arguments.contains("--self-test") {
    do {
        let generalChangeCount = NSPasteboard.general.changeCount
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("logo-helper-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let orderText = "订单号：7010\n客户：测试门店\n商品：咖啡碗\n备注：原订单文字，不发送"
        let filename = "咖啡馆_中文门店标.plt"
        let packet: [String: Any] = ["orderNo": "../../订单测试", "revision": 3, "orderText": orderText, "pltFilename": filename, "summary": "不能代替订单原文的排版摘要", "proof": "data:image/png;base64," + png.base64EncodedString(), "plt": "IN;SP1;PU0,0;PD40,40;PU;SP0;"]
        var baselinePreferredType = "", baselineContainsOrder = false, nativePreferredType = ""
        var nativeRichReaderVerified = false
        func richView(_ source: NSPasteboard) -> (NSTextView, String) {
            let view = NSTextView(frame: .zero); view.isRichText = true; view.importsGraphics = true
            let preferred = view.preferredPasteboardType(from: source.types ?? [], restrictedToTypesFrom: nil)?.rawValue ?? "none"
            return (view, preferred)
        }
        func verifyRichAttachments(_ string: NSAttributedString, expectedText: String, filename: String, png: Data, plt: Data) throws {
            var attachments: [(String, Data)] = []
            string.enumerateAttribute(.attachment, in: NSRange(location: 0, length: string.length)) { value, _, _ in
                guard let attachment = value as? NSTextAttachment, let file = attachment.fileWrapper,
                      let name = file.preferredFilename ?? file.filename, let data = file.regularFileContents else { return }
                attachments.append((name, data))
            }
            guard string.string == expectedText + "\n\u{fffc}\n\u{fffc}\n", attachments.count == 2,
                  attachments[0].0 == "效果确认.png", attachments[0].1 == png,
                  attachments[1].0 == filename, attachments[1].1 == plt else { throw HelperError("富文本接收器未保留完整订单文字及两个原名原字节附件") }
        }
        func checkPacket(_ value: [String: Any], text: String, filename: String) throws {
            let result = try copyPacket(value, board: board, root: root)
            let items = board.pasteboardItems ?? []
            let fileItems = items.filter { $0.string(forType: .fileURL) != nil }
            let textItems = items.filter { $0.string(forType: .string) != nil }
            guard result["fileCount"] as? Int == 2,
                  result["files"] as? [String] == ["效果确认.png", filename],
                  result["textCopied"] as? Bool == !text.isEmpty,
                  result["richTextCopied"] as? Bool == !text.isEmpty,
                  items.count == (text.isEmpty ? 2 : 3), fileItems.count == 2,
                  textItems.count == (text.isEmpty ? 0 : 1),
                  board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])?.count == 2,
                  let folder = result["folder"] as? String, folder.hasPrefix(root.path + "/") else { throw HelperError("独立订单文字与两文件检查失败") }
            if text.isEmpty {
                guard board.string(forType: .string) == nil, board.data(forType: .rtfd) == nil else { throw HelperError("空订单不应复制摘要或文件路径为文字") }
            } else {
                guard items.first?.string(forType: .string) == text,
                      items.first?.string(forType: .fileURL) == nil,
                      Set(items.first?.types ?? []) == Set([NSPasteboard.PasteboardType.string, .rtfd]),
                      board.string(forType: .string) == text,
                      let rtfd = board.data(forType: .rtfd) else { throw HelperError("订单文字必须保留精确纯文本及完整富文本表示") }
                let expectedPNG = try dataFromImageURL(value["proof"] as! String)
                let expectedPLT = Data((value["plt"] as! String).utf8)
                let roundTrip = try NSAttributedString(data: rtfd, options: [.documentType: NSAttributedString.DocumentType.rtfd], documentAttributes: nil)
                try verifyRichAttachments(roundTrip, expectedText: text, filename: filename, png: expectedPNG, plt: expectedPLT)
                let (view, preferred) = richView(board)
                guard view.readSelection(from: board) else { throw HelperError("默认富文本接收器无法粘贴交接内容") }
                try verifyRichAttachments(view.attributedString(), expectedText: text, filename: filename, png: expectedPNG, plt: expectedPLT)
                nativeRichReaderVerified = true
                if baselinePreferredType.isEmpty {
                    let baseline = NSPasteboard.withUniqueName(); defer { baseline.releaseGlobally() }
                    let oldText = NSPasteboardItem(); oldText.setString(text, forType: .string)
                    let urls = [URL(fileURLWithPath: result["folder"] as! String).appendingPathComponent("效果确认.png"), URL(fileURLWithPath: result["folder"] as! String).appendingPathComponent(filename)]
                    baseline.clearContents()
                    guard baseline.writeObjects([oldText] + handoffFileItems(urls)) else { throw HelperError("默认粘贴前后对照准备失败") }
                    let (oldView, oldPreferred) = richView(baseline)
                    guard oldView.readSelection(from: baseline) else { throw HelperError("默认粘贴前后对照读取失败") }
                    baselinePreferredType = oldPreferred; baselineContainsOrder = oldView.string.hasPrefix(text); nativePreferredType = preferred
                }
            }
            let folderURL = URL(fileURLWithPath: folder, isDirectory: true).standardizedFileURL
            let names = try FileManager.default.contentsOfDirectory(atPath: folder)
            guard Set(names) == Set(["效果确认.png", filename]),
                  names.allSatisfy({ !$0.lowercased().hasSuffix(".txt") }),
                  try Data(contentsOf: folderURL.appendingPathComponent(filename)) == Data((value["plt"] as! String).utf8) else { throw HelperError("交接目录包含错误文件或 TXT") }
            for item in fileItems {
                guard item.string(forType: .string) == nil,
                      let path = item.string(forType: .fileURL), let url = URL(string: path), url.isFileURL,
                      url.deletingLastPathComponent().standardizedFileURL.path == folderURL.path,
                      ["效果确认.png", filename].contains(url.lastPathComponent) else { throw HelperError("文件项目必须是目录内独立的 file URL") }
            }
        }
        try checkPacket(packet, text: orderText, filename: filename)
        let emojiFilename = "家👨‍👩‍👧‍👦.plt"
        var emoji = packet; emoji["pltFilename"] = emojiFilename
        try checkPacket(emoji, text: orderText, filename: emojiFilename)
        let unchangedBoard = board.changeCount
        let unchangedFolders = try FileManager.default.contentsOfDirectory(atPath: root.path).count
        let maliciousNames = ["../逃逸.plt", "/tmp/逃逸.plt", "子目录/标志.plt", "子目录\\标志.plt", "a:b.plt", "a\n.plt", "a\u{0}.plt", "\u{202E}标志.plt", ".plt", "...plt", "logo.txt", " logo.plt", String(repeating: "名", count: 70) + ".plt"]
        for name in maliciousNames {
            var invalid = packet; invalid["pltFilename"] = name
            var rejected = false
            do { _ = try copyPacket(invalid, board: board, root: root) } catch { rejected = true }
            guard rejected, board.changeCount == unchangedBoard,
                  try FileManager.default.contentsOfDirectory(atPath: root.path).count == unchangedFolders else { throw HelperError("恶意文件名必须在创建文件或更改剪贴板前被拒绝") }
        }
        for key in ["orderText", "pltFilename"] {
            var invalid = packet; invalid[key] = NSNull()
            var rejected = false
            do { _ = try copyPacket(invalid, board: board, root: root) } catch { rejected = true }
            guard rejected, board.changeCount == unchangedBoard else { throw HelperError("无效交接字段未被拒绝") }
        }
        var empty = packet; empty["orderText"] = ""; empty["pltFilename"] = "空订单文字.plt"
        try checkPacket(empty, text: "", filename: "空订单文字.plt")
        var legacy = packet; legacy.removeValue(forKey: "orderText"); legacy.removeValue(forKey: "pltFilename"); legacy["summary"] = "旧网页兼容文字，同样不生成 TXT"
        try checkPacket(legacy, text: legacy["summary"] as! String, filename: "生产轮廓.plt")
        guard NSPasteboard.general.changeCount == generalChangeCount else { throw HelperError("系统剪贴板在自检期间发生变化") }
        try printJSON(["ok": true, "version": helperVersion, "capabilities": helperCapabilities, "fileItems": 2, "orderTextItem": true, "noTXT": true, "emptyOrderText": true, "legacyWithoutTXT": true, "emojiFilename": true, "maliciousFilenamesRejected": maliciousNames.count, "systemClipboardUnchanged": true,
                       "richTextCopied": true, "nativeRichReaderVerified": nativeRichReaderVerified, "richAttachmentsExact": true,
                       "baselinePreferredType": baselinePreferredType, "baselineContainsOrder": baselineContainsOrder,
                       "richPreferredType": nativePreferredType, "privatePasteboardsOnly": true, "offscreenViewsOnly": true])
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = HelperApp()
    app.delegate = delegate
    app.run()
}
