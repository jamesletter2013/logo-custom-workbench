// Offline catalogue OCR only. Does not launch or change the installed helper.
import Foundation
import Vision
import ImageIO

let input = FileHandle.standardInput.readDataToEndOfFile()
let rows = try JSONSerialization.jsonObject(with: input) as! [[String: String]]
let queue = OperationQueue()
queue.maxConcurrentOperationCount = 3
let outputLock = NSLock()
for row in rows {
    queue.addOperation {
        autoreleasepool {
            var result: [String: Any] = ["key": row["key"]!]
            do {
                let url = URL(fileURLWithPath: row["path"]!)
                guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 1200
                      ] as CFDictionary) else { throw NSError(domain: "SKUImage", code: 1) }
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.recognitionLanguages = ["zh-Hans", "en-US"]
                request.usesLanguageCorrection = false
                request.minimumTextHeight = 0.008
                try VNImageRequestHandler(cgImage: image).perform([request])
                let observations = (request.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
                var lines: [[VNRecognizedTextObservation]] = []
                for observation in observations {
                    if let last = lines.last?.first,
                       abs(last.boundingBox.midY - observation.boundingBox.midY) < min(last.boundingBox.height, observation.boundingBox.height) * 0.55 {
                        lines[lines.count - 1].append(observation)
                    } else { lines.append([observation]) }
                }
                result["text"] = lines.map { line in
                    line.sorted { $0.boundingBox.minX < $1.boundingBox.minX }
                        .compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
                }.joined(separator: "\n")
            } catch { result["error"] = error.localizedDescription }
            let data = try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
            outputLock.lock()
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([10]))
            outputLock.unlock()
        }
    }
}
queue.waitUntilAllOperationsAreFinished()
