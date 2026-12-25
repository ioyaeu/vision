// Lit une image sur l'entrée standard et écrit le texte reconnu par le framework Vision d'Apple.
// macOS seulement ; compiler avec « npm run build:apple-vision ».
// --no-correction : sans correction linguistique, qui peut transformer un nom propre en mot courant.
// --languages=fr-FR,ru-RU : langues attendues, la première prime. --auto : détection par Vision.
// --enhance[=1] : passe d'abord l'image par le filtre CIDocumentEnhancer de Core Image.
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import Vision

let image = FileHandle.standardInput.readDataToEndOfFile()
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
let chosen = CommandLine.arguments.first { $0.hasPrefix("--languages=") }?.dropFirst("--languages=".count)
request.recognitionLanguages = chosen?.split(separator: ",").map(String.init) ?? ["fr-FR", "ru-RU", "de-DE", "it-IT", "en-US"]
request.automaticallyDetectsLanguage = CommandLine.arguments.contains("--auto")
request.usesLanguageCorrection = !CommandLine.arguments.contains("--no-correction")

// Sans filtre, Vision lit les octets d'origine et applique lui-même l'orientation.
func handler() throws -> VNImageRequestHandler {
    guard let option = CommandLine.arguments.first(where: { $0 == "--enhance" || $0.hasPrefix("--enhance=") }) else {
        return VNImageRequestHandler(data: image, options: [:])
    }
    let filter = CIFilter.documentEnhancer()
    filter.inputImage = CIImage(data: image, options: [.applyOrientationProperty: true])
    filter.amount = Float(option.dropFirst("--enhance=".count)) ?? 1
    guard let enhanced = filter.outputImage else {
        throw NSError(domain: "vision", code: 1, userInfo: [NSLocalizedDescriptionKey: "image illisible"])
    }
    return VNImageRequestHandler(ciImage: enhanced, options: [:])
}

do {
    try handler().perform([request])
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}

// Les fragments d'une même ligne du document (un libellé et sa valeur) sont réunis.
// Origine en bas à gauche : la ligne la plus haute a le plus grand midY.
let found = (request.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
var rows: [[VNRecognizedTextObservation]] = []
for observation in found {
    if let first = rows.last?.first,
       abs(first.boundingBox.midY - observation.boundingBox.midY) < first.boundingBox.height / 2 {
        rows[rows.count - 1].append(observation)
    } else {
        rows.append([observation])
    }
}
for row in rows {
    let words = row.sorted { $0.boundingBox.minX < $1.boundingBox.minX }
    print(words.compactMap { $0.topCandidates(1).first?.string }.joined(separator: " "))
}
