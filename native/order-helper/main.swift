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
let helperVersion = "1.5.1"
let helperCapabilities = ["order-text-and-files", "logo-plt-filename", "product-image-search", "product-image-cache", "wecom-draft-fill"] + { () -> [String] in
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
    return ValidatedHandoff(orderNo: orderNo, revision: revision, orderText: orderText, pltFilename: pltFilename, png: png, plt: Data(plt.utf8))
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

func copyPacket(_ packet: [String: Any], board: NSPasteboard = .general, root: URL? = nil) throws -> [String: Any] {
    let validated = try validateHandoffPacket(packet)
    let prepared = try prepareHandoffFiles(validated, root: root)
    do {
        var items: [NSPasteboardItem] = []
        if !validated.orderText.isEmpty {
            let item = NSPasteboardItem()
            item.setString(validated.orderText, forType: .string)
            items.append(item)
        }
        items.append(contentsOf: handoffFileItems(prepared.files))
        board.clearContents()
        guard board.writeObjects(items) else { throw HelperError("系统剪贴板写入失败，请重试") }
    } catch {
        try? FileManager.default.removeItem(at: prepared.folder)
        throw error
    }
    latestFolder = prepared.folder
    return ["ok": true, "fileCount": prepared.files.count, "files": prepared.files.map { $0.lastPathComponent }, "textCopied": !validated.orderText.isEmpty, "folder": prepared.folder.path]
}

// Only the explicit WeCom endpoint can use this driver. It never sends a
// message: the sole keyboard shortcut emitted by the implementation is Cmd+V.
protocol WecomDraftDriver {
    func preflight() throws
    func ensureCurrent() throws
    func insertText(_ text: String) throws
    func writeFiles(_ files: [URL]) throws
    func pasteFiles() throws
    func verify(text: String, files: [URL]) throws
}

func executeWecomDraft(_ handoff: ValidatedHandoff, driver: WecomDraftDriver,
                       prepare: () throws -> PreparedHandoff) throws -> PreparedHandoff {
    try driver.preflight()
    let prepared = try prepare()
    try driver.ensureCurrent()
    try driver.insertText(handoff.orderText)
    try driver.ensureCurrent()
    try driver.writeFiles(prepared.files)
    try driver.ensureCurrent()
    try driver.pasteFiles()
    try driver.verify(text: handoff.orderText, files: prepared.files)
    return prepared
}

private func axValue(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
private func axString(_ element: AXUIElement, _ name: String) -> String? { axValue(element, name) as? String }
private func axElement(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = axValue(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
private func axChildren(_ element: AXUIElement) -> [AXUIElement] { axValue(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
private func axSettable(_ element: AXUIElement, _ name: String) -> Bool {
    var result = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, name as CFString, &result) == .success && result.boolValue
}
private func axEqual(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool {
    guard let a, let b else { return false }
    return CFEqual(a, b)
}

// This structural gate is shared with the synthetic layout tests. It accepts
// only the chat composer layout observed in WeCom 5.0.13; an arbitrary writable
// text area, note editor, sidebar or embedded modal is never a message target.
struct WecomLayoutReader<Node: Equatable> {
    let role: (Node) -> String?
    let subrole: (Node) -> String?
    let value: (Node) -> String?
    let labels: (Node) -> [String]
    let parent: (Node) -> Node?
    let children: (Node) -> [Node]
    let modal: (Node) -> Bool
    let writableEditor: (Node) -> Bool
}
struct WecomComposerLayout<Node> {
    let group: Node
    let headerContainer: Node
    let headerBranch: Node
    let header: Node
    let title: String
}
struct WecomLayoutInspection<Node> {
    let layout: WecomComposerLayout<Node>?
    let failures: [String]
    let metadata: [String: Any]
}
func inspectWecomComposer<Node: Equatable>(_ candidate: Node, window: Node,
                                          reader: WecomLayoutReader<Node>) -> WecomLayoutInspection<Node> {
    var gates: [String: Bool] = [:], failures: [String] = []
    func gate(_ name: String, _ passed: Bool) { gates[name] = passed; if !passed { failures.append(name) } }
    // Metadata deliberately contains role constants, indexes, counts and
    // booleans only. No AXValue, title, description, chat or draft is emitted.
    func safeRole(_ node: Node?) -> String {
        guard let node, let role = reader.role(node), role.hasPrefix("AX"), role.count < 80 else { return "unavailable" }
        return role
    }
    var ancestor: Node? = candidate, reachedWindow = false, ancestorsSafe = true, ancestorRoles: [String] = []
    for _ in 0..<24 {
        guard let node = ancestor else { break }
        ancestorRoles.append(safeRole(node))
        if reader.modal(node) || [kAXSheetRole, kAXDialogSubrole].contains(reader.role(node) ?? "") || reader.subrole(node) == kAXDialogSubrole { ancestorsSafe = false }
        if node == window { reachedWindow = true; break }
        ancestor = reader.parent(node)
    }
    gate("ancestors_safe", ancestorsSafe); gate("reached_window", reachedWindow)
    gate("text_area", reader.role(candidate) == kAXTextAreaRole)
    gate("writable_editor", reader.writableEditor(candidate))
    let scroll = reader.parent(candidate), group = scroll.flatMap(reader.parent), outer = group.flatMap(reader.parent)
    gate("parent_scroll", scroll.map { reader.role($0) == kAXScrollAreaRole } ?? false)
    gate("composer_split_group", group.map { reader.role($0) == kAXSplitGroupRole } ?? false)
    let scrollChildren = scroll.map(reader.children) ?? []
    gate("scroll_children", scrollChildren.filter({ reader.role($0) == kAXTextAreaRole }) == [candidate] &&
         scrollChildren.allSatisfy({ $0 == candidate || reader.role($0) == kAXScrollBarRole }))
    let siblings = group.map(reader.children) ?? [], index = scroll.flatMap { siblings.firstIndex(of: $0) }
    gate("composer_index", index.map { $0 > 0 && $0 + 1 < siblings.count } ?? false)
    let previous: Node? = index.flatMap { $0 > 0 ? siblings[$0 - 1] : nil }
    let next: Node? = index.flatMap { $0 + 1 < siblings.count ? siblings[$0 + 1] : nil }
    gate("preceding_separator", previous.map { reader.role($0) == kAXSplitterRole } ?? false)
    gate("following_emoji", next.map { reader.role($0) == kAXButtonRole && reader.labels($0).contains("表情") } ?? false)
    gate("history_table", index.map { cursor in
        siblings[..<cursor].contains { reader.role($0) == kAXScrollAreaRole && reader.children($0).contains { reader.role($0) == kAXTableRole } }
    } ?? false)
    gate("history_search", siblings.contains { reader.role($0) == kAXButtonRole && reader.labels($0).contains("查找聊天记录") })
    gate("outer_split_group", outer.map { reader.role($0) == kAXSplitGroupRole } ?? false)
    let outerChildren = outer.map(reader.children) ?? [], immediateGroupIndex = group.flatMap { outerChildren.firstIndex(of: $0) }
    var headerContainer = outer, headerBranch = group, crossedWrapper = false, wrapperShapeKnown = true
    if immediateGroupIndex == 0, let outer, let group {
        crossedWrapper = true
        let roles = outerChildren.map { reader.role($0) ?? "" }
        // Raw AX exposes a wrapper that CUA flattens. Only these two layouts
        // have been observed: File Transfer Assistant's sole composer child,
        // and group chat's composer / splitter / member-sidebar triplet.
        wrapperShapeKnown = outerChildren.first == group &&
            (roles == [kAXSplitGroupRole] || roles == [kAXSplitGroupRole, kAXSplitterRole, kAXScrollAreaRole])
        headerContainer = wrapperShapeKnown ? reader.parent(outer) : nil
        headerBranch = wrapperShapeKnown ? outer : nil
    }
    gate("transparent_wrapper_shape", wrapperShapeKnown)
    gate("header_container_split_group", headerContainer.map { reader.role($0) == kAXSplitGroupRole } ?? false)
    let headerChildren = headerContainer.map(reader.children) ?? []
    let groupIndex = headerBranch.flatMap { headerChildren.firstIndex(of: $0) }
    gate("group_index", groupIndex.map { $0 > 0 } ?? false)
    var layout: WecomComposerLayout<Node>?, headerCandidates: [[String: Any]] = []
    if let groupIndex, groupIndex > 0, let group, let headerContainer, let headerBranch {
        for headerIndex in (0..<groupIndex).reversed() {
            let header = headerChildren[headerIndex], role = reader.role(header)
            let value = reader.value(header)
            let staticTransfer = role == kAXStaticTextRole && (value == "文件传输助手" || reader.labels(header).contains("文件传输助手"))
            let addMembersBefore = headerIndex > 0 && reader.role(headerChildren[headerIndex - 1]) == kAXButtonRole && reader.labels(headerChildren[headerIndex - 1]).contains("添加群成员")
            if [kAXStaticTextRole, kAXTextFieldRole].contains(role ?? "") {
                headerCandidates.append(["index": headerIndex, "role": safeRole(header), "hasValue": value != nil,
                                         "nonemptyValue": value?.isEmpty == false, "staticTransfer": staticTransfer, "addMembersBefore": addMembersBefore])
            }
            if layout == nil && staticTransfer {
                layout = WecomComposerLayout(group: group, headerContainer: headerContainer, headerBranch: headerBranch, header: header, title: "文件传输助手")
            } else if layout == nil && role == kAXTextFieldRole && addMembersBefore,
                      let title = value, !title.isEmpty, title.count <= 200 {
                layout = WecomComposerLayout(group: group, headerContainer: headerContainer, headerBranch: headerBranch, header: header, title: title)
            }
        }
    }
    gate("stable_header", layout != nil)
    let metadata: [String: Any] = ["gates": gates, "failedStages": failures, "ancestorRoles": ancestorRoles,
                                  "candidateRole": safeRole(candidate), "parentRole": safeRole(scroll), "groupRole": safeRole(group),
                                  "outerRole": safeRole(outer), "scrollChildRoles": scrollChildren.map { safeRole($0) },
                                  "groupChildRoles": siblings.map { safeRole($0) }, "composerIndex": index ?? -1,
                                  "previousRole": safeRole(previous), "nextRole": safeRole(next), "groupIndex": groupIndex ?? -1,
                                  "immediateGroupIndex": immediateGroupIndex ?? -1, "crossedWrapper": crossedWrapper,
                                  "headerContainerRole": safeRole(headerContainer), "headerContainerChildRoles": headerChildren.map { safeRole($0) },
                                  "headerCandidates": headerCandidates]
    return WecomLayoutInspection(layout: layout, failures: failures, metadata: metadata)
}
func requireWecomComposer<Node: Equatable>(_ candidate: Node, window: Node,
                                          reader: WecomLayoutReader<Node>) throws -> WecomComposerLayout<Node> {
    let inspected = inspectWecomComposer(candidate, window: window, reader: reader)
    guard inspected.failures.isEmpty, let layout = inspected.layout else {
        throw HelperError("未识别到企业微信当前聊天的普通消息输入框（WLAYOUT_\(inspected.failures.first ?? "unknown")），未填入；请关闭备注、侧栏或弹窗并点击聊天底部输入框")
    }
    return layout
}

func wecomRowLabelsMatch(_ labels: [String], title: String) -> Bool {
    labels.contains { $0 == title || $0.hasPrefix(title + " ") || $0.hasPrefix(title + "\n") }
}
private func axLabels(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXIdentifierAttribute].compactMap { axString(element, $0) }.filter { !$0.isEmpty }
}
private func nativeWecomLayoutReader() -> WecomLayoutReader<AXUIElement> {
    WecomLayoutReader(role: { axString($0, kAXRoleAttribute) }, subrole: { axString($0, kAXSubroleAttribute) },
                      value: { axString($0, kAXValueAttribute) }, labels: axLabels,
                      parent: { axElement($0, kAXParentAttribute) }, children: axChildren,
                      modal: { (axValue($0, kAXModalAttribute) as? NSNumber)?.boolValue == true },
                      writableEditor: { axSettable($0, kAXValueAttribute) && axSettable($0, kAXFocusedAttribute) })
}
private func wecomSemanticMetadata(_ element: AXUIElement) -> [String: Any] {
    var result: [String: Any] = [:]
    let attributes = [("title", kAXTitleAttribute), ("value", kAXValueAttribute), ("description", kAXDescriptionAttribute), ("help", kAXHelpAttribute), ("identifier", kAXIdentifierAttribute)]
    for (name, attribute) in attributes {
        let value = axString(element, attribute)
        result[name] = ["present": value != nil,
                        "emojiEquals": value == "表情", "emojiContains": value?.contains("表情") == true,
                        "historyEquals": value == "查找聊天记录", "historyContains": value?.contains("查找聊天记录") == true,
                        "membersEquals": value == "添加群成员", "membersContains": value?.contains("添加群成员") == true,
                        "transferEquals": value == "文件传输助手", "transferContains": value?.contains("文件传输助手") == true]
    }
    return result
}
private func wecomAXStructureMetadata(_ editor: AXUIElement, window: AXUIElement) -> [String: Any] {
    func role(_ node: AXUIElement) -> String { axString(node, kAXRoleAttribute) ?? "unavailable" }
    func subrole(_ node: AXUIElement) -> String { axString(node, kAXSubroleAttribute) ?? "unavailable" }
    var ancestors: [[String: Any]] = [], level: AXUIElement? = editor
    for depth in 0..<24 {
        guard let node = level else { break }
        let rawModal = axValue(node, kAXModalAttribute)
        var entry: [String: Any] = ["depth": depth, "role": role(node), "subrole": subrole(node), "isMainWindow": axEqual(node, window), "modalPresent": rawModal != nil]
        if let rawModal {
            let type = CFGetTypeID(rawModal)
            entry["modalType"] = type == CFBooleanGetTypeID() ? "boolean" : type == CFNumberGetTypeID() ? "number" : type == CFStringGetTypeID() ? "string" : "other"
            if let number = rawModal as? NSNumber { entry["modalNumber"] = number.doubleValue; entry["modalBoolean"] = number.boolValue }
        }
        ancestors.append(entry)
        if axEqual(node, window) { break }
        level = axElement(node, kAXParentAttribute)
    }
    var composerButtons: [[String: Any]] = []
    if let scroll = axElement(editor, kAXParentAttribute), let group = axElement(scroll, kAXParentAttribute) {
        for (index, child) in axChildren(group).enumerated() where role(child) == kAXButtonRole {
            composerButtons.append(["index": index, "role": role(child), "attributes": wecomSemanticMetadata(child)])
        }
    }
    var outerLayers: [[String: Any]] = []
    if let scroll = axElement(editor, kAXParentAttribute), let group = axElement(scroll, kAXParentAttribute) {
        var current = group
        for depth in 0..<8 {
            guard let parent = axElement(current, kAXParentAttribute) else { break }
            let children = axChildren(parent)
            var candidates: [[String: Any]] = []
            for (index, child) in children.enumerated() where [kAXStaticTextRole, kAXTextFieldRole, kAXButtonRole].contains(role(child)) {
                candidates.append(["index": index, "role": role(child), "hasValue": axString(child, kAXValueAttribute) != nil,
                                   "nonemptyValue": axString(child, kAXValueAttribute)?.isEmpty == false,
                                   "attributes": wecomSemanticMetadata(child)])
            }
            outerLayers.append(["depth": depth, "parentRole": role(parent), "parentSubrole": subrole(parent),
                                "childRoles": children.map(role), "currentIndex": children.firstIndex(where: { axEqual($0, current) }) ?? -1,
                                "headerCandidates": candidates])
            if axEqual(parent, window) { break }
            current = parent
        }
    }
    return ["ancestors": ancestors, "composerButtons": composerButtons, "outerLayers": outerLayers]
}

func wecomLayoutCheck() -> [String: Any] {
    var result: [String: Any] = ["readOnly": true, "accessibilityTrusted": AXIsProcessTrusted(), "eventPostingTrusted": CGPreflightPostEventAccess()]
    guard AXIsProcessTrusted() else { result["stage"] = "permission"; return result }
    let matches = NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == "com.tencent.WeWorkMac" && !$0.isTerminated }
    result["matchingApplicationCount"] = matches.count
    guard matches.count == 1, let app = matches.first else { result["stage"] = "application"; return result }
    let axApp = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(axApp, 1)
    guard let window = axElement(axApp, kAXMainWindowAttribute), let editor = axElement(axApp, kAXFocusedUIElementAttribute) else {
        result["stage"] = "main_window_or_focused_element"; return result
    }
    let inspection = inspectWecomComposer(editor, window: window, reader: nativeWecomLayoutReader())
    result["layout"] = inspection.metadata; result["stage"] = inspection.failures.first ?? "layout_ok"
    result["rawStructure"] = wecomAXStructureMetadata(editor, window: window)
    result["windowStandard"] = axString(window, kAXSubroleAttribute) == kAXStandardWindowSubrole
    result["focusedWindowIsMain"] = axEqual(axElement(axApp, kAXFocusedWindowAttribute), window)
    result["valueReadable"] = axString(editor, kAXValueAttribute) != nil
    result["valueEmpty"] = axString(editor, kAXValueAttribute)?.isEmpty == true
    result["numberOfCharactersReadable"] = axValue(editor, kAXNumberOfCharactersAttribute) is NSNumber
    if let count = axValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber { result["numberOfCharacters"] = count.intValue }
    result["editorChildCount"] = axChildren(editor).count
    result["selectedRangeReadable"] = axValue(editor, kAXSelectedTextRangeAttribute) != nil
    result["valueSettable"] = axSettable(editor, kAXValueAttribute)
    result["focusSettable"] = axSettable(editor, kAXFocusedAttribute)
    if let value = axString(editor, kAXValueAttribute) { result["valueUTF16Count"] = value.utf16.count }
    var rowCount = 0, visited = 0
    func countRows(_ node: AXUIElement) {
        visited += 1; guard visited <= 5000 else { return }
        if axString(node, kAXRoleAttribute) == kAXRowRole, (axValue(node, kAXSelectedAttribute) as? NSNumber)?.boolValue == true { rowCount += 1 }
        for child in axChildren(node) { countRows(child) }
    }
    countRows(window)
    result["selectedRowCount"] = rowCount; result["treeWithinLimit"] = visited <= 5000
    if inspection.failures.isEmpty, let layout = inspection.layout {
        result["selectedChatHeaderMatches"] = (try? wecomChatIdentity(window, layout: layout)) != nil
    }
    return result
}

private struct WecomChatIdentity {
    let row: AXUIElement
    let composerGroup: AXUIElement
    let headerContainer: AXUIElement
    let headerBranch: AXUIElement
    let header: AXUIElement
    let title: String
}
private func wecomChatIdentity(_ window: AXUIElement, layout: WecomComposerLayout<AXUIElement>) throws -> WecomChatIdentity {
    var selected: [AXUIElement] = [], visited = 0
    func walk(_ node: AXUIElement) throws {
        visited += 1
        guard visited <= 5000 else { throw HelperError("企业微信当前窗口结构过大，未操作输入框；请先关闭侧栏或弹窗") }
        if axString(node, kAXRoleAttribute) == kAXRowRole,
           (axValue(node, kAXSelectedAttribute) as? NSNumber)?.boolValue == true { selected.append(node) }
        for child in axChildren(node) { try walk(child) }
    }
    try walk(window)
    guard selected.count == 1 else { throw HelperError("无法唯一确认企业微信当前聊天，请先选中要交接的聊天并点击空白输入框") }
    var labels: [String] = []
    func collect(_ node: AXUIElement, _ depth: Int) {
        guard depth <= 8 else { return }
        labels.append(contentsOf: axLabels(node))
        for child in axChildren(node) { collect(child, depth + 1) }
    }
    collect(selected[0], 0)
    guard wecomRowLabelsMatch(labels, title: layout.title) else {
        throw HelperError("企业微信选中聊天与消息标题不一致，未操作输入框")
    }
    return WecomChatIdentity(row: selected[0], composerGroup: layout.group, headerContainer: layout.headerContainer,
                             headerBranch: layout.headerBranch, header: layout.header, title: layout.title)
}

func wecomDraftMatches(_ actual: String, numberOfCharacters: Int, insertedText: String) -> Bool {
    // Qt-backed WeCom versions expose attachment cells as U+FFFC, while the
    // current accessibility bridge can expose the localized [未知] marker.
    let suffixes = ["\u{fffc}\u{fffc}", "[未知][未知]"]
    return suffixes.contains { suffix in
        actual == insertedText + suffix && [insertedText.utf16.count + 2, actual.utf16.count].contains(numberOfCharacters)
    }
}

final class NativeWecomDraftDriver: WecomDraftDriver {
    private let bundleID = "com.tencent.WeWorkMac"
    private var application: NSRunningApplication?
    private var axApplication: AXUIElement?
    private var window: AXUIElement?
    private var editor: AXUIElement?
    private var chat: WecomChatIdentity?
    private var expectedText = ""
    private var clipboardCount: Int?

    private func currentEditorValue() throws -> String {
        guard let editor, let text = axString(editor, kAXValueAttribute),
              let count = axValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber,
              count.intValue == text.utf16.count else {
            throw HelperError("无法可靠读取企业微信输入框内容，未继续填入；请检查当前草稿")
        }
        return text
    }
    private func selectionAtEnd() -> Bool {
        guard let editor, let value = axValue(editor, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() else { return false }
        let selection = value as! AXValue
        guard AXValueGetType(selection) == .cfRange else { return false }
        var range = CFRange()
        return AXValueGetValue(selection, .cfRange, &range) && range.location == expectedText.utf16.count && range.length == 0
    }
    private func requireOrdinaryEditor(_ candidate: AXUIElement, in window: AXUIElement) throws -> WecomComposerLayout<AXUIElement> {
        try requireWecomComposer(candidate, window: window, reader: nativeWecomLayoutReader())
    }
    func preflight() throws {
        guard AXIsProcessTrusted() else {
            throw HelperError("一键填入需要辅助功能权限：请在系统设置 → 隐私与安全性 → 辅助功能中开启“定制交接助手”，重新打开助手后再试")
        }
        guard CGPreflightPostEventAccess() else {
            throw HelperError("一键填入需要键盘控制权限：请在系统设置 → 隐私与安全性 → 辅助功能中开启“定制交接助手”，重新打开助手后再试")
        }
        let matches = NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == bundleID && !$0.isTerminated }
        guard matches.count == 1, let running = matches.first else { throw HelperError("请先打开并登录企业微信，选中要交接的聊天和空白消息输入框") }
        let axApp = AXUIElementCreateApplication(running.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 1.0)
        guard let main = axElement(axApp, kAXMainWindowAttribute),
              axString(main, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              (axValue(main, "AXSheets") as? [AXUIElement] ?? []).isEmpty,
              let input = axElement(axApp, kAXFocusedUIElementAttribute) else {
            throw HelperError("企业微信正在显示弹窗或无法找到当前聊天，请关闭弹窗并点击空白消息输入框")
        }
        let layout = try requireOrdinaryEditor(input, in: main)
        application = running; axApplication = axApp; window = main; editor = input
        chat = try wecomChatIdentity(main, layout: layout)
        guard try currentEditorValue().isEmpty, axChildren(input).isEmpty else {
            throw HelperError("企业微信当前输入框已有草稿或附件，未覆盖；请先处理现有草稿再一键填入")
        }
        guard running.activate(options: [.activateIgnoringOtherApps]) else { throw HelperError("企业微信无法切到前台，未填入") }
        let until = Date().addingTimeInterval(2)
        while NSWorkspace.shared.frontmostApplication?.processIdentifier != running.processIdentifier && Date() < until { Thread.sleep(forTimeInterval: 0.04) }
        guard AXUIElementSetAttributeValue(input, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else { throw HelperError("无法聚焦企业微信消息输入框，未填入") }
        try ensureCurrent()
    }
    private func ensureTarget() throws {
        guard let application, let axApplication, let window, let editor, let chat,
              NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier,
              axEqual(axElement(axApplication, kAXFocusedWindowAttribute), window),
              axEqual(axElement(axApplication, kAXMainWindowAttribute), window),
              axEqual(axElement(axApplication, kAXFocusedUIElementAttribute), editor),
              (axValue(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else {
            throw HelperError("企业微信焦点或窗口已变化，已停止；请检查当前草稿，勿重复填入")
        }
        let layout = try requireOrdinaryEditor(editor, in: window)
        let current = try wecomChatIdentity(window, layout: layout)
        guard axEqual(current.row, chat.row), axEqual(current.composerGroup, chat.composerGroup),
              axEqual(current.headerContainer, chat.headerContainer), axEqual(current.headerBranch, chat.headerBranch),
              axEqual(current.header, chat.header), current.title == chat.title else {
            throw HelperError("企业微信当前聊天已变化，已停止；请检查当前草稿，勿重复填入")
        }
        if let clipboardCount, NSPasteboard.general.changeCount != clipboardCount {
            throw HelperError("剪贴板内容已变化，未粘贴旧附件；请检查企业微信草稿")
        }
    }
    func ensureCurrent() throws {
        try ensureTarget()
        guard try currentEditorValue() == expectedText, selectionAtEnd() else {
            throw HelperError("企业微信输入框内容已变化，已停止；请检查当前草稿，勿重复填入")
        }
    }
    func insertText(_ text: String) throws {
        try ensureCurrent()
        guard let editor, axChildren(editor).isEmpty else { throw HelperError("企业微信输入框已有附件，未覆盖") }
        let inserted = text.isEmpty ? "" : text + "\n"
        if !inserted.isEmpty {
            guard AXUIElementSetAttributeValue(editor, kAXValueAttribute as CFString, inserted as CFString) == .success else {
                throw HelperError("订单文字未能填入企业微信，未粘贴附件")
            }
        }
        expectedText = inserted
        var range = CFRange(location: inserted.utf16.count, length: 0)
        guard let selection = AXValueCreate(.cfRange, &range),
              AXUIElementSetAttributeValue(editor, kAXSelectedTextRangeAttribute as CFString, selection) == .success else {
            throw HelperError("订单文字已填入，但无法定位附件插入位置；请检查企业微信草稿")
        }
        try ensureCurrent()
    }
    func writeFiles(_ files: [URL]) throws {
        try ensureCurrent()
        let board = NSPasteboard.general
        board.clearContents()
        guard board.writeObjects(handoffFileItems(files)) else { throw HelperError("附件剪贴板写入失败，请检查企业微信草稿") }
        clipboardCount = board.changeCount
        guard board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] == files else {
            throw HelperError("附件剪贴板校验失败，未继续粘贴")
        }
    }
    func pasteFiles() throws {
        try ensureCurrent()
        guard let application,
              let down = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: false) else { throw HelperError("无法向企业微信粘贴附件") }
        down.flags = .maskCommand; up.flags = .maskCommand
        down.postToPid(application.processIdentifier); up.postToPid(application.processIdentifier)
    }
    func verify(text: String, files: [URL]) throws {
        // WeCom 5.0.13 exposes each pasted file as [未知] in AXValue, without
        // AXChildren or a filename. We establish provenance before Cmd+V from
        // the exact two generated file URLs, then require exactly two new file
        // placeholders and the complete unchanged editable order text.
        guard files.count == 2, let editor else { throw HelperError("交接附件数量无效，已停止") }
        let until = Date().addingTimeInterval(4)
        repeat {
            try ensureTarget()
            if let actual = axString(editor, kAXValueAttribute),
               let count = axValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber,
               wecomDraftMatches(actual, numberOfCharacters: count.intValue, insertedText: expectedText) {
                return
            }
            Thread.sleep(forTimeInterval: 0.08)
        } while Date() < until
        throw HelperError("已尝试填入，但未核对到完整订单文字和两个附件；请检查企业微信当前草稿，勿重复点击或发送未核对内容")
    }
}

final class WecomFillRequests {
    private enum State { case pending, completed([String: Any]), failed(String) }
    private struct Entry { let fingerprint: String; var state: State }
    private var entries: [String: Entry] = [:]
    private var active = false
    func fill(_ packet: [String: Any], driver: WecomDraftDriver = NativeWecomDraftDriver(),
              prepare: ((ValidatedHandoff) throws -> PreparedHandoff)? = nil) throws -> [String: Any] {
        guard let requestID = packet["requestId"] as? String, requestID.count == 36, UUID(uuidString: requestID) != nil else {
            throw HelperError("一键填入请求编号无效，请刷新工作台")
        }
        let key = requestID.lowercased()
        let encoded = try JSONSerialization.data(withJSONObject: packet, options: [.sortedKeys])
        let fingerprint = SHA256.hash(data: encoded).map { String(format: "%02x", $0) }.joined()
        if let old = entries[key] {
            guard old.fingerprint == fingerprint else { throw HelperError("相同填入请求对应不同内容，未操作企业微信") }
            switch old.state {
            case .pending: throw HelperError("此订单正在填入企业微信，请勿重复点击")
            case .completed(let result): return result
            case .failed(let message): throw HelperError(message)
            }
        }
        guard !active else { throw HelperError("另一个订单正在填入企业微信，请勿重复点击") }
        guard entries.count < 512 else { throw HelperError("本次助手会话的填入请求已达上限，请重新打开助手") }
        let handoff = try validateHandoffPacket(packet)
        guard packet["orderText"] is String, packet["pltFilename"] is String else { throw HelperError("请用新版工作台准备订单文字和附件") }
        entries[key] = Entry(fingerprint: fingerprint, state: .pending); active = true
        defer { active = false }
        do {
            let prepared = try executeWecomDraft(handoff, driver: driver, prepare: { try prepare?(handoff) ?? prepareHandoffFiles(handoff) })
            latestFolder = prepared.folder
            let result: [String: Any] = ["ok": true, "requestId": requestID, "draftFilled": true, "textInserted": !handoff.orderText.isEmpty,
                                         "fileCount": 2, "files": prepared.files.map { $0.lastPathComponent }, "target": "com.tencent.WeWorkMac", "sent": false]
            entries[key]?.state = .completed(result)
            return result
        } catch {
            let message = error.localizedDescription
            entries[key]?.state = .failed(message)
            throw error
        }
    }
}
let wecomFillRequests = WecomFillRequests()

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
            respond(200, ["name": "logo-studio-order-helper", "protocol": 1, "version": helperVersion, "capabilities": helperCapabilities, "platform": "macOS", "session": session, "accessibilityTrusted": AXIsProcessTrusted(), "eventPostingTrusted": CGPreflightPostEventAccess()], origin: origin); return true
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
                } else if path == "/v1/fill-wecom" {
                    DispatchQueue.main.async { [self] in
                        do { send(200, try wecomFillRequests.fill(json), origin: origin) }
                        catch { send(422, ["error": error.localizedDescription], origin: origin) }
                    }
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
    @objc func quit() { NSApp.terminate(nil) }
}

func printJSON(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

func selfTestWecomDraft() throws -> [String: Any] {
    final class Driver: WecomDraftDriver {
        var actions: [String] = [], failAt: Int? = nil, onPreflight: (() throws -> Void)?
        func action(_ value: String) throws { actions.append(value); if actions.count == failAt { throw HelperError("模拟停止") } }
        func preflight() throws { try action("preflight"); try onPreflight?() }
        func ensureCurrent() throws { try action("guard") }
        func insertText(_ text: String) throws { try action("text") }
        func writeFiles(_ files: [URL]) throws { try action("files") }
        func pasteFiles() throws { try action("paste-v") }
        func verify(text: String, files: [URL]) throws { try action("verify") }
    }
    func require(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        guard condition() else { throw HelperError("企微填入自检失败：" + message) }
    }
    struct LayoutNode {
        var role: String
        var subrole: String? = nil
        var value: String? = nil
        var labels: [String] = []
        var parent: Int? = nil
        var children: [Int] = []
        var modal = false
        var writable = false
    }
    var layoutNodes: [Int: LayoutNode] = [
        1: LayoutNode(role: kAXWindowRole, subrole: kAXStandardWindowSubrole, children: [2]),
        2: LayoutNode(role: kAXSplitGroupRole, parent: 1, children: [3, 4]),
        3: LayoutNode(role: kAXStaticTextRole, value: "文件传输助手", parent: 2),
        4: LayoutNode(role: kAXSplitGroupRole, parent: 2, children: [5, 7, 8, 10, 11]),
        5: LayoutNode(role: kAXScrollAreaRole, parent: 4, children: [6]),
        6: LayoutNode(role: kAXTableRole, parent: 5),
        7: LayoutNode(role: kAXSplitterRole, parent: 4),
        8: LayoutNode(role: kAXScrollAreaRole, parent: 4, children: [9, 12]),
        9: LayoutNode(role: kAXTextAreaRole, value: "", parent: 8, writable: true),
        10: LayoutNode(role: kAXButtonRole, labels: ["表情"], parent: 4),
        11: LayoutNode(role: kAXButtonRole, labels: ["查找聊天记录"], parent: 4),
        12: LayoutNode(role: kAXScrollBarRole, parent: 8),
    ]
    let layoutReader = WecomLayoutReader<Int>(role: { layoutNodes[$0]?.role }, subrole: { layoutNodes[$0]?.subrole },
                                             value: { layoutNodes[$0]?.value }, labels: { layoutNodes[$0]?.labels ?? [] },
                                             parent: { layoutNodes[$0]?.parent }, children: { layoutNodes[$0]?.children ?? [] },
                                             modal: { layoutNodes[$0]?.modal ?? false }, writableEditor: { layoutNodes[$0]?.writable ?? false })
    let validFileTransfer = try requireWecomComposer(9, window: 1, reader: layoutReader)
    try require(validFileTransfer.group == 4 && validFileTransfer.header == 3 && validFileTransfer.title == "文件传输助手", "实测文件传输助手布局")
    layoutNodes[3]?.value = nil; layoutNodes[3]?.labels = ["文件传输助手"]
    let labeledTransfer = try requireWecomComposer(9, window: 1, reader: layoutReader)
    try require(labeledTransfer.title == "文件传输助手", "文件传输助手静态header只有title或description时仍可识别")
    layoutNodes[3]?.value = "文件传输助手"; layoutNodes[3]?.labels = []
    let diagnostic = inspectWecomComposer(9, window: 1, reader: layoutReader)
    let diagnosticData = try JSONSerialization.data(withJSONObject: diagnostic.metadata)
    let diagnosticString = String(data: diagnosticData, encoding: .utf8) ?? ""
    try require(!diagnosticString.contains("文件传输助手"), "诊断不包含聊天名或任何用户文字")
    let originalLayout = layoutNodes
    // The raw File Transfer Assistant has a transparent single-child wrapper.
    layoutNodes[15] = LayoutNode(role: kAXSplitGroupRole, parent: 2, children: [4])
    layoutNodes[4]?.parent = 15; layoutNodes[2]?.children = [3, 15]
    let wrappedTransfer = try requireWecomComposer(9, window: 1, reader: layoutReader)
    try require(wrappedTransfer.headerContainer == 2 && wrappedTransfer.headerBranch == 15 && wrappedTransfer.header == 3, "实测文件传输助手透明wrapper及身份")
    layoutNodes = originalLayout
    func mustRejectLayout(_ candidate: Int, _ message: String) throws {
        var rejected = false
        do { _ = try requireWecomComposer(candidate, window: 1, reader: layoutReader) } catch { rejected = true }
        try require(rejected, message)
    }
    layoutNodes[20] = LayoutNode(role: kAXScrollAreaRole, parent: 4, children: [21])
    layoutNodes[21] = LayoutNode(role: kAXTextAreaRole, value: "", parent: 20, writable: true)
    layoutNodes[4]?.children.append(20)
    try mustRejectLayout(21, "同窗口可写侧栏或备注编辑器不能成为发送目标")
    layoutNodes = originalLayout; layoutNodes[4]?.modal = true
    try mustRejectLayout(9, "嵌入modal祖先被拒绝")
    layoutNodes = originalLayout; layoutNodes[4]?.subrole = kAXDialogSubrole
    try mustRejectLayout(9, "嵌入dialog祖先被拒绝")
    layoutNodes = originalLayout; layoutNodes[4]?.role = kAXSheetRole
    try mustRejectLayout(9, "嵌入sheet祖先被拒绝")
    layoutNodes = originalLayout; layoutNodes[10]?.labels = ["备注"]
    try mustRejectLayout(9, "没有紧邻表情按钮的可写编辑器被拒绝")
    layoutNodes = originalLayout; layoutNodes[6]?.role = kAXGroupRole
    try mustRejectLayout(9, "没有先前聊天历史表格的面板被拒绝")
    layoutNodes = originalLayout; layoutNodes[3]?.value = "随意侧栏标题"
    try mustRejectLayout(9, "未知静态标题不能当会话头")
    layoutNodes = originalLayout
    layoutNodes[3]?.role = kAXTextFieldRole; layoutNodes[3]?.value = "测试交接群"
    layoutNodes[14] = LayoutNode(role: kAXButtonRole, labels: ["添加群成员"], parent: 2)
    layoutNodes[2]?.children = [14, 3, 4]
    let groupWithoutWrapper = layoutNodes
    layoutNodes[15] = LayoutNode(role: kAXSplitGroupRole, parent: 2, children: [4, 16, 17])
    layoutNodes[16] = LayoutNode(role: kAXSplitterRole, parent: 15)
    layoutNodes[17] = LayoutNode(role: kAXScrollAreaRole, parent: 15)
    layoutNodes[4]?.parent = 15; layoutNodes[2]?.children = [14, 3, 15]
    let validGroup = try requireWecomComposer(9, window: 1, reader: layoutReader)
    try require(validGroup.title == "测试交接群" && validGroup.headerContainer == 2 && validGroup.headerBranch == 15, "实测群聊带成员侧栏wrapper及稳定header")
    let validWrappedGroup = layoutNodes
    layoutNodes[15]?.children = [4, 17, 16]
    try mustRejectLayout(9, "未知wrapper子项顺序被拒绝")
    layoutNodes = validWrappedGroup; layoutNodes[15]?.children.append(14)
    try mustRejectLayout(9, "wrapper额外按钮被拒绝")
    layoutNodes = validWrappedGroup
    layoutNodes[18] = LayoutNode(role: kAXSplitGroupRole, parent: 2, children: [15])
    layoutNodes[15]?.parent = 18; layoutNodes[2]?.children = [14, 3, 18]
    try mustRejectLayout(9, "只跨一层wrapper，不穿透未知多层布局")
    layoutNodes = validWrappedGroup
    try require(wecomRowLabelsMatch(["测试交接群 甲: 旧消息", "10:00"], title: validGroup.title) &&
                wecomRowLabelsMatch(["测试交接群 [草稿] 订单信息", "刚刚"], title: validGroup.title), "新消息、时间和本次草稿不会改变会话身份")
    try require(!wecomRowLabelsMatch(["别的群 甲: 测试交接群"], title: validGroup.title), "预览内容提及会话名不等于选中同一会话")
    layoutNodes[3]?.value = "已切换群聊"
    let changedGroup = try requireWecomComposer(9, window: 1, reader: layoutReader)
    try require(changedGroup.title != validGroup.title, "会话标题变化必须可检测")
    let before = NSPasteboard.general.changeCount
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let png = bitmap.representation(using: .png, properties: [:])!
    let packet: [String: Any] = ["requestId": UUID().uuidString, "orderNo": "TEST-7010", "revision": 3, "orderText": "订单号：TEST-7010\n客户：自检门店", "pltFilename": "测试门店.plt", "proof": "data:image/png;base64," + png.base64EncodedString(), "plt": "IN;SP1;PU0,0;PD40,40;PU;"]
    let folder = URL(fileURLWithPath: "/not-created-wecom-self-test", isDirectory: true)
    let files = [folder.appendingPathComponent("效果确认.png"), folder.appendingPathComponent("测试门店.plt")]
    let prepare: (ValidatedHandoff) throws -> PreparedHandoff = { _ in PreparedHandoff(folder: folder, files: files) }
    let store = WecomFillRequests(), driver = Driver()
    let first = try store.fill(packet, driver: driver, prepare: prepare)
    try require(first["draftFilled"] as? Bool == true && first["sent"] as? Bool == false, "只填草稿且不发送")
    try require(first["requestId"] as? String == packet["requestId"] as? String, "请求编号")
    try require(first["textInserted"] as? Bool == true, "完整可编辑订单文字")
    try require(first["files"] as? [String] == ["效果确认.png", "测试门店.plt"], "两附件原名")
    let expected = ["preflight", "guard", "text", "guard", "files", "guard", "paste-v", "verify"]
    try require(driver.actions == expected, "动作顺序只含文字、文件粘贴及核对")
    _ = try store.fill(packet, driver: driver, prepare: prepare)
    try require(driver.actions == expected, "重复成功请求不再填入")
    var changed = packet; changed["orderText"] = "不可替换请求内容"
    var changedRejected = false
    do { _ = try store.fill(changed, driver: driver, prepare: prepare) } catch { changedRejected = true }
    try require(changedRejected && driver.actions == expected, "篡改请求无副作用")
    for stage in 1...expected.count {
        let mock = Driver(), requests = WecomFillRequests(); mock.failAt = stage
        var rejected = false, preparations = 0
        let make: (ValidatedHandoff) throws -> PreparedHandoff = { _ in preparations += 1; return PreparedHandoff(folder: folder, files: files) }
        do { _ = try requests.fill(packet, driver: mock, prepare: make) } catch { rejected = true }
        try require(rejected && mock.actions == Array(expected.prefix(stage)), "每阶段失败立即停止")
        if stage == 1 { try require(preparations == 0, "无权限或非空草稿时不生成文件") }
        do { _ = try requests.fill(packet, driver: mock, prepare: make) } catch { }
        try require(mock.actions.count == stage, "失败请求不自动重试")
    }
    let outer = Driver(), concurrent = WecomFillRequests(); var competing = packet; competing["requestId"] = UUID().uuidString
    var competingRejected = false
    outer.onPreflight = {
        do { _ = try concurrent.fill(competing, driver: Driver(), prepare: prepare) } catch { competingRejected = true }
    }
    _ = try concurrent.fill(packet, driver: outer, prepare: prepare)
    try require(competingRejected, "并发请求不触发第二次填入")
    var empty = packet; empty["requestId"] = UUID().uuidString; empty["orderText"] = ""
    let emptyResult = try store.fill(empty, driver: Driver(), prepare: prepare)
    try require(emptyResult["textInserted"] as? Bool == false, "空订单不伪造文字")
    let privateBoard = NSPasteboard.withUniqueName()
    defer { privateBoard.releaseGlobally() }
    privateBoard.clearContents()
    try require(privateBoard.writeObjects(handoffFileItems(files)), "独立文件剪贴板写入")
    try require(privateBoard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] == files, "本次两个文件URL可精确读回")
    try require(privateBoard.string(forType: .string) == nil, "附件粘贴不混入文字")
    let inserted = "订单：含[未知]的原文\n"
    try require(wecomDraftMatches(inserted + "[未知][未知]", numberOfCharacters: inserted.utf16.count + 2, insertedText: inserted), "两个本地化附件标记")
    try require(wecomDraftMatches(inserted + "\u{fffc}\u{fffc}", numberOfCharacters: inserted.utf16.count + 2, insertedText: inserted), "两个原生附件标记")
    for bad in [inserted, inserted + "[未知]", inserted + "[未知][未知][未知]", "被改订单\n[未知][未知]", inserted + "[未知][未知]多余内容"] {
        try require(!wecomDraftMatches(bad, numberOfCharacters: bad.utf16.count, insertedText: inserted), "不完整或被修改的草稿不能声称成功")
    }
    try require(NSPasteboard.general.changeCount == before, "不触碰系统剪贴板")
    return ["ok": true, "noSendAction": true, "onlyPasteShortcut": true, "duplicateRequests": true, "concurrentRequests": true, "allFailureStagesStop": expected.count, "attachmentEvidence": true, "systemClipboardUnchanged": true, "nativeUIUntouched": true, "strictComposerLayout": true, "noteAndModalEditorsRejected": true, "stableConversationIdentity": true]
}

if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--product-search" {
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
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--wecom-layout-check" {
    do { try printJSON(wecomLayoutCheck()) }
    catch { try? printJSON(["error": "layout_metadata_failed"]); exit(1) }
} else if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--self-test-wecom" {
    do { try printJSON(selfTestWecomDraft()) }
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
        func checkPacket(_ value: [String: Any], text: String, filename: String) throws {
            let result = try copyPacket(value, board: board, root: root)
            let items = board.pasteboardItems ?? []
            let fileItems = items.filter { $0.string(forType: .fileURL) != nil }
            let textItems = items.filter { $0.string(forType: .string) != nil }
            guard result["fileCount"] as? Int == 2,
                  result["files"] as? [String] == ["效果确认.png", filename],
                  result["textCopied"] as? Bool == !text.isEmpty,
                  items.count == (text.isEmpty ? 2 : 3), fileItems.count == 2,
                  textItems.count == (text.isEmpty ? 0 : 1),
                  board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])?.count == 2,
                  let folder = result["folder"] as? String, folder.hasPrefix(root.path + "/") else { throw HelperError("独立订单文字与两文件检查失败") }
            if text.isEmpty {
                guard board.string(forType: .string) == nil else { throw HelperError("空订单不应复制摘要或文件路径为文字") }
            } else {
                guard items.first?.string(forType: .string) == text,
                      items.first?.string(forType: .fileURL) == nil,
                      items.first?.types == [.string],
                      board.string(forType: .string) == text else { throw HelperError("订单文字必须是独立的纯文字项目") }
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
        try printJSON(["ok": true, "version": helperVersion, "capabilities": helperCapabilities, "fileItems": 2, "orderTextItem": true, "noTXT": true, "emptyOrderText": true, "legacyWithoutTXT": true, "emojiFilename": true, "maliciousFilenamesRejected": maliciousNames.count, "systemClipboardUnchanged": true])
    } catch { try? printJSON(["error": error.localizedDescription]); exit(1) }
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = HelperApp()
    app.delegate = delegate
    app.run()
}
