import Foundation

// Cartella del backup nell'iCloud Drive del dispositivo. Le scritture passano da NSFileCoordinator
// perché sugli stessi file lavora anche il processo di sistema che li sincronizza.
struct BackupFolder {
    enum Failure: LocalizedError {
        case unavailable, invalidName, missing
        var errorDescription: String? {
            switch self {
            case .unavailable: return "iCloud Drive non è attivo: accendilo nelle Impostazioni del dispositivo, nella sezione iCloud"
            case .invalidName: return "nome del file non valido"
            case .missing: return "la copia non c'è più in iCloud"
            }
        }
    }

    let url: URL
    private let files = FileManager.default

    init(url: URL) { self.url = url }

    // Da non chiamare sul thread principale: la prima volta il sistema prepara il contenitore.
    static func iCloud() throws -> BackupFolder {
        guard let container = FileManager.default.url(forUbiquityContainerIdentifier: nil) else { throw Failure.unavailable }
        let documents = container.appendingPathComponent("Documents", isDirectory: true) // la sola parte visibile nell'app File
        try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
        return BackupFolder(url: documents)
    }

    struct Entry { let name: String; let size: Int; let date: Date }

    func list() throws -> [Entry] {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isDirectoryKey]
        return try files.contentsOfDirectory(at: url, includingPropertiesForKeys: Array(keys)).compactMap { item in
            let values = try item.resourceValues(forKeys: keys)
            guard values.isDirectory != true, let name = Self.realName(item.lastPathComponent) else { return nil }
            return Entry(name: name, size: values.fileSize ?? 0, date: values.contentModificationDate ?? .distantPast)
        }
    }

    // Un file non ancora scaricato può comparire come ".nome.icloud".
    static func realName(_ name: String) -> String? {
        guard name.hasPrefix(".") else { return name }
        guard name.hasSuffix(".icloud") else { return nil }
        return String(name.dropFirst().dropLast(".icloud".count))
    }

    // Mette al suo posto un file già completo. `previous`: nome che aveva la copia prima che il quaderno venisse rinominato.
    func store(_ source: URL, as name: String, replacing previous: String?) throws {
        let target = try location(name)
        if let previous = previous, previous != name {
            let old = try location(previous)
            if files.fileExists(atPath: old.path), !files.fileExists(atPath: target.path) { try move(old, to: target) }
        }
        try coordinated { coordinator, refusal, attempt in
            coordinator.coordinate(writingItemAt: target, options: .forReplacing, error: refusal) { place in
                attempt {
                    if files.fileExists(atPath: place.path) { _ = try files.replaceItemAt(place, withItemAt: source) }
                    else { try files.moveItem(at: source, to: place) }
                }
            }
        }
    }

    // Copia fuori da iCloud, scaricando prima il file se serve.
    func copy(_ name: String, to destination: URL) throws {
        let source = try location(name)
        if files.isUbiquitousItem(at: source) { try files.startDownloadingUbiquitousItem(at: source) }
        try? files.removeItem(at: destination) // resto di una lettura precedente
        try coordinated { coordinator, refusal, attempt in
            coordinator.coordinate(readingItemAt: source, options: [], error: refusal) { place in
                attempt {
                    guard files.fileExists(atPath: place.path) else { throw Failure.missing }
                    try files.copyItem(at: place, to: destination)
                }
            }
        }
    }

    private func move(_ old: URL, to target: URL) throws {
        try coordinated { coordinator, refusal, attempt in
            coordinator.coordinate(writingItemAt: old, options: .forMoving, writingItemAt: target, options: .forReplacing, error: refusal) { from, to in
                attempt {
                    try files.moveItem(at: from, to: to)
                    coordinator.item(at: from, didMoveTo: to)
                }
            }
        }
    }

    // NSFileCoordinator segnala il suo rifiuto con un puntatore e non lascia passare gli errori del blocco:
    // qui diventano entrambi un normale throw.
    private func coordinated(_ work: (NSFileCoordinator, NSErrorPointer, (() throws -> Void) -> Void) -> Void) throws {
        var refusal: NSError?, failure: Error?
        work(NSFileCoordinator(), &refusal) { action in
            do { try action() } catch { failure = error }
        }
        if let error = refusal ?? failure { throw error }
    }

    // Il nome arriva dalla pagina web: non deve poter uscire dalla cartella.
    private func location(_ name: String) throws -> URL {
        guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/") else { throw Failure.invalidName }
        return url.appendingPathComponent(name, isDirectory: false)
    }
}
