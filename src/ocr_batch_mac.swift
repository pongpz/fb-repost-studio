import Foundation
import Vision
import ImageIO

struct OcrItem: Codable {
    let path: String
    let text: String
}

let args = CommandLine.arguments
if args.count < 3 {
    exit(1)
}

let inputPath = args[1]
let outputPath = args[2]

guard let inData = try? Data(contentsOf: URL(fileURLWithPath: inputPath)),
      let paths = try? JSONDecoder().decode([String].self, from: inData) else {
    try? "[]".data(using: .utf8)?.write(to: URL(fileURLWithPath: outputPath))
    exit(0)
}

var results: [OcrItem] = []

for imgPath in paths {
    var recognizedText = ""
    let url = URL(fileURLWithPath: imgPath)
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["vi-VN", "en-US"]
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        do {
            try handler.perform([request])
            if let observations = request.results {
                let lines = observations.compactMap { $0.topCandidates(1).first?.string }
                recognizedText = lines.joined(separator: "\n")
            }
        } catch {
            recognizedText = ""
        }
    }
    results.append(OcrItem(path: imgPath, text: recognizedText))
}

let encoder = JSONEncoder()
if let outData = try? encoder.encode(results) {
    try? outData.write(to: URL(fileURLWithPath: outputPath))
}
