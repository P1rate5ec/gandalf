// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import Foundation

/// One file the computer sent to the phone. `id` is its unique name = the file name in `dir`.
struct ShowItem: Codable, Identifiable, Equatable {
    let id: String
    let caption: String
    let received: Date
}

/// Received `show` files: Documents/Show/<id> plus an `items.json` index, newest first.
@MainActor
final class ShowInbox: ObservableObject {
    static let shared = ShowInbox(
        dir: FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            // isDirectory: ByteStreamReader.writeToFile throws notDirectory unless hasDirectoryPath.
            .appendingPathComponent("Show", isDirectory: true))

    let dir: URL
    @Published private(set) var items: [ShowItem]

    private var index: URL { dir.appendingPathComponent("items.json") }

    init(dir: URL) {
        self.dir = dir
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try? Data(contentsOf: dir.appendingPathComponent("items.json"))
        items = data.flatMap { try? JSONDecoder().decode([ShowItem].self, from: $0) } ?? []
    }

    func add(id: String, caption: String, received: Date = .now) {
        guard !items.contains(where: { $0.id == id }) else { return }
        items.insert(ShowItem(id: id, caption: caption, received: received), at: 0)
        save()
    }

    func url(for item: ShowItem) -> URL {
        dir.appendingPathComponent(item.id)
    }

    func remove(_ item: ShowItem) {
        try? FileManager.default.removeItem(at: url(for: item))
        items.removeAll { $0.id == item.id }
        save()
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(items) else { return }
        try? data.write(to: index, options: .atomic)
    }
}

/// The inbox's file name for a file the Mac sent (`GET /phone/files/:id`): its id, already a plain name
/// (HTTPSTransport.isPlainID), plus the extension of the name it was sent with when that is short letters and
/// digits, so Quick Look knows the type. Nothing else from the sent name reaches the file system.
func inboxFileName(id: String, name: String) -> String {
    let ext = (name as NSString).pathExtension
    let plain = !ext.isEmpty && ext.count <= 10
        && ext.unicodeScalars.allSatisfy { $0.isASCII && CharacterSet.alphanumerics.contains($0) }
    return plain ? "\(id).\(ext.lowercased())" : id
}
