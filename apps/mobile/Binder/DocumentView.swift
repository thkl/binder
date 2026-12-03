import SwiftUI
import UIKit
import PDFKit
import ImageIO

struct DocumentView: View {
    @State private var document: BinderDocumentSummary
    let serverURL: String
    private let onCurrentVersionDeleted: (BinderDocumentSummary) -> Void
    private let onDocumentDeleted: (String) -> Void
    private let onDocumentOpened: ((String, Bool) -> Void)?
    private let onComposeRequested: ((BinderDocumentSummary) -> Void)?
    private let isCombineModeActive: Bool
    private let currentUserUUID: String?
    @Environment(\.dismiss) private var dismiss

    @State private var loadedPDF: PreparedPDFDocument?
    @State private var loadedImage: UIImage?
    @State private var documentCapabilities: Set<String> = []
    @State private var pdfFileURL: URL?
    @State private var isLoading = true
    @State private var isWaitingForMalwareScan = false
    @State private var isRequeuing = false
    @State private var hasRequeued = false
    @State private var isDeleting = false
    @State private var showingDeleteConfirmation = false
    @State private var errorMessage: String?
    @State private var activeSheet: DocumentPDFSheet?
    @State private var actionAlert: DocumentPDFAlert?

    init(
        document: BinderDocumentSummary,
        serverURL: String,
        onCurrentVersionDeleted: @escaping (BinderDocumentSummary) -> Void = { _ in },
        onDocumentDeleted: @escaping (String) -> Void = { _ in },
        onDocumentOpened: ((String, Bool) -> Void)? = nil,
        onComposeRequested: ((BinderDocumentSummary) -> Void)? = nil,
        isCombineModeActive: Bool = false,
        currentUserUUID: String? = nil
    ) {
        _document = State(initialValue: document)
        self.serverURL = serverURL
        self.onCurrentVersionDeleted = onCurrentVersionDeleted
        self.onDocumentDeleted = onDocumentDeleted
        self.onDocumentOpened = onDocumentOpened
        self.onComposeRequested = onComposeRequested
        self.isCombineModeActive = isCombineModeActive
        self.currentUserUUID = currentUserUUID
    }

    private var filename: String {
        let original = document.originalFilename.trimmingCharacters(in: .whitespacesAndNewlines)
        if !original.isEmpty { return original }
        return isImageDocument ? "document.jpg" : "document.pdf"
    }

    private var displayTitle: String {
        let title = document.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return title.isEmpty ? filename : title
    }

    private var canSplitDocument: Bool {
        guard documentCapabilities.contains("split") else { return false }
        guard (document.pageCount ?? 0) > 1 else { return false }
        return !["uploaded", "scanning", "quarantined"].contains(document.status ?? "")
    }

    private var canComposeDocument: Bool {
        guard documentCapabilities.contains("compose") else { return false }
        return (document.pageCount ?? 0) > 0 &&
            !["uploaded", "scanning", "quarantined"].contains(document.status ?? "")
    }

    private var canRotateDocument: Bool {
        documentCapabilities.contains("page-rotation") &&
            (document.pageCount ?? 0) > 0 &&
            !["uploaded", "scanning", "quarantined"].contains(document.status ?? "")
    }

    private var canRequeueDocument: Bool {
        !hasRequeued && ["failed", "ready", "quarantined"].contains(document.status ?? "")
    }

    private var canManageConnections: Bool {
        guard let currentUserUUID else { return false }
        return document.ownerUuid == currentUserUUID
    }

    private var isPDFDocument: Bool {
        document.mimeType == nil || document.mimeType == "application/pdf"
    }

    private var isImageDocument: Bool {
        document.mimeType?.hasPrefix("image/") == true
    }

    var body: some View {
        Group {
            if let loadedPDF {
                PDFDocumentView(document: loadedPDF.document)
                    .background(Color(uiColor: .secondarySystemBackground))
            } else if let loadedImage {
                Image(uiImage: loadedImage)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(uiColor: .secondarySystemBackground))
            } else if isLoading {
                ProgressView(isWaitingForMalwareScan ? "Waiting for malware scan…" : "Loading document…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 12) {
                    ContentUnavailableView(
                        isImageDocument ? "Couldn’t load image" : "Couldn’t load PDF",
                        systemImage: "doc.questionmark",
                        description: Text(errorMessage ?? "Check your connection and try again.")
                    )
                    Button("Retry") {
                        Task { await loadPDFWhenViewIsReady() }
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
        .navigationTitle(displayTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button {
                        if let pdfFileURL { activeSheet = .share(pdfFileURL) }
                    } label: {
                        Label(isImageDocument ? "Share image" : "Share PDF", systemImage: "square.and.arrow.up")
                    }
                    .disabled(pdfFileURL == nil || isCombineModeActive)
                    .accessibilityIdentifier("share-document-pdf")

                    Button {
                        activeSheet = .metadata(document)
                    } label: {
                        Label("Metadata", systemImage: "info.circle")
                    }
                    .accessibilityIdentifier("show-document-metadata")

                    Button {
                        activeSheet = .sharing(document.uuid)
                    } label: {
                        Label("Share access", systemImage: "person.2")
                    }
                    .disabled(isCombineModeActive)
                    .accessibilityIdentifier("manage-document-sharing")

                    if canRequeueDocument || canSplitDocument || canComposeDocument || canRotateDocument || canManageConnections {
                        Divider()
                    }

                    if canManageConnections {
                        Button {
                            activeSheet = .connections(document)
                        } label: {
                            Label("Links & reminders", systemImage: "link")
                        }
                        .disabled(isCombineModeActive)
                    }

                    if canRequeueDocument {
                        Button {
                            Task { await requeueDocument() }
                        } label: {
                            Label(isRequeuing ? "Requeueing…" : "Requeue", systemImage: "arrow.clockwise")
                        }
                        .disabled(isRequeuing || isCombineModeActive)
                    }
                    if canRotateDocument {
                        Button {
                            activeSheet = .rotate(document)
                        } label: {
                            Label("Rotate a page", systemImage: "rotate.right")
                        }
                        .disabled(isCombineModeActive)
                    }
                    if canSplitDocument {
                        Button {
                            activeSheet = .split(document)
                        } label: {
                            Label("Split PDF", systemImage: "scissors")
                        }
                        .disabled(isCombineModeActive)
                    }
                    if canComposeDocument {
                        Button {
                            if let onComposeRequested {
                                let target = document
                                dismiss()
                                Task { @MainActor in
                                    try? await Task.sleep(for: .milliseconds(350))
                                    onComposeRequested(target)
                                }
                            } else {
                                activeSheet = .compose(document)
                            }
                        } label: {
                            Label(
                                onComposeRequested == nil ? "Combine with another PDF" : "Select PDFs to combine",
                                systemImage: "doc.on.doc"
                            )
                        }
                        .disabled(isCombineModeActive)
                    }

                    Divider()
                    Button(role: .destructive) {
                        showingDeleteConfirmation = true
                    } label: {
                        Label("Delete document", systemImage: "trash")
                    }
                    .disabled(isDeleting || isCombineModeActive)
                } label: {
                    Label("Document actions", systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("document-actions")
            }
        }
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case .share(let fileURL):
                PDFShareSheet(fileURL: fileURL)
            case .metadata(let document):
                DocumentMetadataSheet(
                    document: document,
                    serverURL: serverURL,
                    currentUserUUID: currentUserUUID,
                    onCurrentVersionChanged: { currentDocument in
                        self.document = currentDocument
                        onCurrentVersionDeleted(currentDocument)
                    }
                )
            case .sharing(let documentUUID):
                ShareManagementView(
                    resource: .documents,
                    resourceUUID: documentUUID,
                    serverURL: serverURL
                )
            case .connections(let document):
                DocumentConnectionsView(
                    document: document,
                    serverURL: serverURL,
                    currentUserUUID: currentUserUUID ?? ""
                )
            case .split(let document):
                DocumentSplitView(document: document, serverURL: serverURL)
            case .compose(let document):
                DocumentComposeView(targetDocument: document, serverURL: serverURL)
            case .rotate(let document):
                DocumentRotateView(document: document, serverURL: serverURL)
            }
        }
        .alert(item: $actionAlert) { alert in
            Alert(
                title: Text(alert.title),
                message: Text(alert.message),
                dismissButton: .default(Text("OK"))
            )
        }
        .confirmationDialog(
            "Delete document?",
            isPresented: $showingDeleteConfirmation,
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                Task { await deleteDocument() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This permanently deletes the document. If it has versions, only this version is deleted and the remaining version history is kept.")
        }
        .task(id: "\(serverURL)-\(document.uuid)") {
            await loadPDFWhenViewIsReady()
        }
    }

    @MainActor
    private func loadPDFWhenViewIsReady() async {
        isLoading = true
        isWaitingForMalwareScan = false
        errorMessage = nil
        loadedPDF = nil
        loadedImage = nil
        if let pdfFileURL {
            try? FileManager.default.removeItem(at: pdfFileURL.deletingLastPathComponent())
        }
        pdfFileURL = nil
        defer { isLoading = false }
        do {
            // Let the navigation push finish before starting network and PDF work.
            try await Task.sleep(for: .milliseconds(450))
            do {
                let isNew = try await BinderAPI.shared.markDocumentOpened(
                    serverURL: serverURL,
                    documentUUID: document.uuid
                )
                document.isNew = isNew
                onDocumentOpened?(document.uuid, isNew)
            } catch {
                // Opening the document remains useful even if review-state sync fails.
            }
            documentCapabilities = await BinderAPI.shared.documentCapabilities(
                serverURL: serverURL,
                mimeType: document.mimeType
            )
            let data: Data
            while true {
                try Task.checkCancellation()
                let latestDocument = try await BinderAPI.shared.documentSummary(
                    serverURL: serverURL,
                    documentUUID: document.uuid
                )
                document = latestDocument
                if latestDocument.status == "quarantined" {
                    throw BinderAPIError.server("This document was quarantined and cannot be opened.")
                }

                if ["uploaded", "scanning"].contains(latestDocument.status ?? "") {
                    isWaitingForMalwareScan = true
                    try await Task.sleep(for: .seconds(2))
                    continue
                }

                isWaitingForMalwareScan = false
                do {
                    data = try await BinderAPI.shared.documentFile(
                        serverURL: serverURL,
                        documentUUID: document.uuid
                    )
                    break
                } catch BinderAPIError.server("The document is waiting for malware scanning") {
                    // The scan may start between the status refresh and the file request.
                    isWaitingForMalwareScan = true
                    try await Task.sleep(for: .seconds(2))
                }
            }
            let safeFilename = URL(fileURLWithPath: filename).lastPathComponent
            let localURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("Binder-\(UUID().uuidString)", isDirectory: true)
                .appendingPathComponent(safeFilename)
            try FileManager.default.createDirectory(
                at: localURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            try data.write(to: localURL, options: .atomic)
            if isImageDocument {
                let imageData = await Task.detached(priority: .userInitiated) {
                    Self.previewImageData(at: localURL)
                }.value
                guard let imageData, let image = UIImage(data: imageData) else {
                    try? FileManager.default.removeItem(at: localURL.deletingLastPathComponent())
                    throw BinderPDFError.unreadableDocument
                }
                if Task.isCancelled {
                    try? FileManager.default.removeItem(at: localURL.deletingLastPathComponent())
                    return
                }
                loadedImage = image
                pdfFileURL = localURL
                return
            }
            let preparedPDF = try await Task.detached(priority: .userInitiated) {
                guard let pdfDocument = PDFDocument(url: localURL) else {
                    try? FileManager.default.removeItem(at: localURL.deletingLastPathComponent())
                    throw BinderPDFError.unreadableDocument
                }
                return PreparedPDFDocument(document: pdfDocument, fileURL: localURL)
            }.value
            if Task.isCancelled {
                try? FileManager.default.removeItem(at: preparedPDF.fileURL.deletingLastPathComponent())
                return
            }
            loadedPDF = preparedPDF
            pdfFileURL = preparedPDF.fileURL
        } catch {
            if error is CancellationError { return }
            isWaitingForMalwareScan = false
            if loadedPDF == nil && loadedImage == nil {
                errorMessage = error.localizedDescription
            } else {
                actionAlert = DocumentPDFAlert(title: "Couldn’t share document", message: error.localizedDescription)
            }
        }
    }

    nonisolated private static func previewImageData(at url: URL) -> Data? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(
                source,
                0,
                [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceThumbnailMaxPixelSize: 2400,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                ] as CFDictionary
              ) else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }

    @MainActor
    private func requeueDocument() async {
        guard !isRequeuing else { return }
        isRequeuing = true
        defer { isRequeuing = false }
        do {
            _ = try await BinderAPI.shared.requeueDocument(
                serverURL: serverURL,
                documentUUID: document.uuid
            )
            hasRequeued = true
            actionAlert = DocumentPDFAlert(
                title: "Processing queued",
                message: "The document has been queued for processing again."
            )
        } catch {
            actionAlert = DocumentPDFAlert(title: "Couldn’t requeue document", message: error.localizedDescription)
        }
    }

    @MainActor
    private func deleteDocument() async {
        guard !isDeleting else { return }
        isDeleting = true
        defer { isDeleting = false }
        do {
            if let newCurrentVersion = try await BinderAPI.shared.deleteDocumentOrVersion(
                serverURL: serverURL,
                documentUUID: document.uuid
            ) {
                onCurrentVersionDeleted(newCurrentVersion)
            }
            onDocumentDeleted(document.uuid)
            dismiss()
        } catch {
            actionAlert = DocumentPDFAlert(
                title: "Couldn’t delete document",
                message: error.localizedDescription
            )
        }
    }
}

private struct DocumentPDFAlert: Identifiable {
    let id = UUID()
    let title: String
    let message: String
}

private enum DocumentPDFSheet: Identifiable {
    case share(URL)
    case metadata(BinderDocumentSummary)
    case sharing(String)
    case connections(BinderDocumentSummary)
    case split(BinderDocumentSummary)
    case compose(BinderDocumentSummary)
    case rotate(BinderDocumentSummary)

    var id: String {
        switch self {
        case .share(let url): "share-\(url.absoluteString)"
        case .metadata(let document): "metadata-\(document.uuid)"
        case .sharing(let uuid): "sharing-\(uuid)"
        case .connections(let document): "connections-\(document.uuid)"
        case .split(let document): "split-\(document.uuid)"
        case .compose(let document): "compose-\(document.uuid)"
        case .rotate(let document): "rotate-\(document.uuid)"
        }
    }
}

private struct DocumentMetadataSheet: View {
    @State private var document: BinderDocumentSummary
    @State private var folders: [BinderFolder] = []
    @State private var versions: [BinderDocumentSummary] = []
    @State private var isLoadingFolders = true
    @State private var isLoadingMetadata = true
    @State private var isLoadingVersions = true
    @State private var folderError: String?
    @State private var metadataError: String?
    @State private var versionError: String?
    @State private var versionToDelete: BinderDocumentSummary?
    @State private var confirmVersionDelete = false
    @State private var versionDeleteError: String?
    @State private var isDeletingVersion = false
    @State private var navigationPath: [DocumentMetadataRoute] = []
    let serverURL: String
    let currentUserUUID: String?
    let onCurrentVersionChanged: (BinderDocumentSummary) -> Void
    @Environment(\.dismiss) private var dismiss

    init(
        document: BinderDocumentSummary,
        serverURL: String,
        currentUserUUID: String? = nil,
        onCurrentVersionChanged: @escaping (BinderDocumentSummary) -> Void
    ) {
        _document = State(initialValue: document)
        self.serverURL = serverURL
        self.currentUserUUID = currentUserUUID
        self.onCurrentVersionChanged = onCurrentVersionChanged
    }

    private var metadataRows: [(label: String, value: String)] {
        guard let metadata = document.metadataSummary else { return [] }
        var rows: [(String, String)] = []
        if let value = metadata.documentType?.name { rows.append(("Document type", value)) }
        if let value = metadata.category?.name { rows.append(("Category", value)) }
        if let value = metadata.issuer?.name { rows.append(("Issuer", value)) }
        if let tags = metadata.tags, !tags.isEmpty {
            rows.append(("Tags", tags.map(\.name).joined(separator: ", ")))
        }
        rows.append(contentsOf: (metadata.custom ?? []).map { ($0.label, $0.value.displayText) })
        return rows
    }

    var body: some View {
        NavigationStack(path: $navigationPath) {
            List {
                Section("Document") {
                    LabeledContent("Title", value: document.title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                                   ? document.title ?? document.originalFilename
                                   : document.originalFilename)
                    LabeledContent("Filename", value: document.originalFilename)
                    if let pageCount = document.pageCount {
                        LabeledContent("Pages", value: String(pageCount))
                    }
                }

                Section("Version history") {
                    if isLoadingVersions {
                        ProgressView("Loading versions…")
                    } else if let versionError {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(versionError, systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("Retry") { Task { await loadVersionHistory() } }
                                .frame(minHeight: 44)
                        }
                    } else if sortedVersions.isEmpty {
                        Text("No version history available")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(sortedVersions) { version in
                            let isCurrent = version.versionParentUuid == nil
                            if version.uuid == document.uuid {
                                DocumentVersionRow(version: version, isCurrent: isCurrent)
                                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                        versionDeleteAction(version)
                                    }
                            } else {
                                NavigationLink(value: DocumentMetadataRoute.version(version.uuid)) {
                                    DocumentVersionRow(version: version, isCurrent: isCurrent)
                                }
                                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                    versionDeleteAction(version)
                                }
                            }
                        }
                        if sortedVersions.count == 1 {
                            Text("No previous versions")
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section("Metadata") {
                    if isLoadingMetadata {
                        ProgressView("Refreshing metadata…")
                    } else if metadataRows.isEmpty {
                        Text("No metadata assigned")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(metadataRows.enumerated()), id: \.offset) { item in
                            let row = item.element
                            LabeledContent(row.label, value: row.value)
                        }
                    }
                    if let metadataError {
                        Label(metadataError, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Button("Retry") { Task { await loadDocumentInfo() } }
                    }
                }

                Section("Folders") {
                    if isLoadingFolders {
                        ProgressView("Loading folders…")
                    } else if let folderError {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(folderError, systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("Retry") { Task { await loadDocumentInfo() } }
                                .frame(minHeight: 44)
                        }
                    } else if sortedFolders.isEmpty {
                        Text("No folders assigned")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(sortedFolders) { folder in
                            Text(folder.path(in: folders))
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Document info")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: DocumentMetadataRoute.self) { route in
                switch route {
                case .edit:
                    DocumentMetadataEditorView(document: document, serverURL: serverURL) { updatedDocument, updatedFolders in
                        document = updatedDocument
                        folders = updatedFolders
                        isLoadingFolders = false
                        isLoadingMetadata = false
                        folderError = nil
                        metadataError = nil
                        Task { await loadDocumentInfo() }
                    }
                case .version(let uuid):
                    if let version = versions.first(where: { $0.uuid == uuid }) {
                        DocumentView(
                            document: version,
                            serverURL: serverURL,
                            onCurrentVersionDeleted: { currentDocument in
                                document = currentDocument
                                onCurrentVersionChanged(currentDocument)
                            },
                            currentUserUUID: currentUserUUID
                        )
                    } else {
                        ContentUnavailableView("Version unavailable", systemImage: "doc.questionmark")
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    NavigationLink(value: DocumentMetadataRoute.edit) {
                        Text("Edit")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents(navigationPath.isEmpty ? [.medium, .large] : [.large])
        .presentationDragIndicator(navigationPath.isEmpty ? .visible : .hidden)
        .task { await loadDocumentInfo() }
        .confirmationDialog(
            "Delete this version?",
            isPresented: $confirmVersionDelete,
            titleVisibility: .visible
        ) {
            Button("Delete version", role: .destructive) {
                Task { await deleteVersion() }
            }
            Button("Cancel", role: .cancel) { versionToDelete = nil }
        } message: {
            Text("This permanently deletes the PDF version. If it is current, the previous version becomes current.")
        }
        .alert(
            "Couldn’t delete version",
            isPresented: Binding(
                get: { versionDeleteError != nil },
                set: { if !$0 { versionDeleteError = nil } }
            )
        ) {
            Button("OK", role: .cancel) { versionDeleteError = nil }
        } message: {
            Text(versionDeleteError ?? "")
        }
    }

    private var sortedFolders: [BinderFolder] {
        folders.sorted {
            $0.path(in: folders).localizedStandardCompare($1.path(in: folders)) == .orderedAscending
        }
    }

    private var sortedVersions: [BinderDocumentSummary] {
        versions.sorted { ($0.versionNumber ?? 0) > ($1.versionNumber ?? 0) }
    }

    @ViewBuilder
    private func versionDeleteAction(_ version: BinderDocumentSummary) -> some View {
        if sortedVersions.count > 1 {
            Button(role: .destructive) {
                versionToDelete = version
                confirmVersionDelete = true
            } label: {
                Label("Delete version", systemImage: "trash")
            }
            .disabled(isDeletingVersion)
        }
    }

    @MainActor
    private func loadDocumentInfo() async {
        isLoadingFolders = true
        isLoadingMetadata = true
        folderError = nil
        metadataError = nil

        async let documentRequest = BinderAPI.shared.documentSummary(
            serverURL: serverURL,
            documentUUID: document.uuid
        )
        async let foldersRequest = BinderAPI.shared.foldersForDocument(
            serverURL: serverURL,
            documentUUID: document.uuid
        )
        async let versionsRequest = BinderAPI.shared.documentVersions(
            serverURL: serverURL,
            documentUUID: document.uuid
        )

        do {
            document = try await documentRequest
        } catch {
            metadataError = error.localizedDescription
        }
        isLoadingMetadata = false

        do {
            folders = try await foldersRequest
        } catch {
            folderError = error.localizedDescription
        }
        isLoadingFolders = false

        do {
            versions = try await versionsRequest
            versionError = nil
        } catch {
            versionError = error.localizedDescription
        }
        isLoadingVersions = false
    }

    @MainActor
    private func loadVersionHistory() async {
        isLoadingVersions = true
        versionError = nil
        defer { isLoadingVersions = false }
        do {
            versions = try await BinderAPI.shared.documentVersions(
                serverURL: serverURL,
                documentUUID: document.uuid
            )
            versionError = nil
        } catch {
            versionError = error.localizedDescription
        }
    }

    @MainActor
    private func deleteVersion() async {
        guard let version = versionToDelete, !isDeletingVersion else { return }
        isDeletingVersion = true
        defer {
            isDeletingVersion = false
            versionToDelete = nil
        }
        do {
            let currentDocument = try await BinderAPI.shared.deleteDocumentVersion(
                serverURL: serverURL,
                documentUUID: version.uuid
            )
            if version.uuid == document.uuid || version.versionParentUuid == nil {
                document = currentDocument
                navigationPath = []
                onCurrentVersionChanged(currentDocument)
            }
            await loadVersionHistory()
        } catch {
            versionDeleteError = error.localizedDescription
        }
    }
}

private enum DocumentMetadataRoute: Hashable {
    case edit
    case version(String)
}

private struct DocumentVersionRow: View {
    let version: BinderDocumentSummary
    let isCurrent: Bool

    private var title: String {
        let candidate = version.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return candidate.isEmpty ? version.originalFilename : candidate
    }

    private var createdDate: String? {
        guard let createdAt = version.createdAt else { return nil }
        let fractionalFormatter = ISO8601DateFormatter()
        fractionalFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = fractionalFormatter.date(from: createdAt)
            ?? ISO8601DateFormatter().date(from: createdAt)
        return date?.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Version \(version.versionNumber ?? 1)")
                    .font(.headline)
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                HStack(spacing: 8) {
                    if let createdDate {
                        Text(createdDate)
                    }
                    if let pageCount = version.pageCount {
                        Text("\(pageCount) pages")
                    }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            if isCurrent {
                Label("Current", systemImage: "checkmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(.tint)
                    .labelStyle(.titleAndIcon)
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct PDFDocumentView: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .systemBackground
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document {
            view.document = document
        }
    }
}

private struct PreparedPDFDocument: @unchecked Sendable {
    let document: PDFDocument
    let fileURL: URL
}

private enum BinderPDFError: LocalizedError {
    case unreadableDocument

    var errorDescription: String? {
        switch self {
        case .unreadableDocument:
            "The server response isn’t a readable document."
        }
    }
}

private struct PDFShareSheet: UIViewControllerRepresentable {
    let fileURL: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {
        // The activity controller is created for the selected document and does not need updates.
    }
}

private struct DocumentConnectionsView: View {
    let document: BinderDocumentSummary
    let serverURL: String
    let currentUserUUID: String

    @Environment(\.dismiss) private var dismiss
    @State private var links: [BinderDocumentLink] = []
    @State private var reminders: [BinderDocumentReminder] = []
    @State private var candidates: [BinderDocumentLinkTarget] = []
    @State private var candidateQuery = ""
    @State private var selectedCandidateUUID = ""
    @State private var relationship = "related"
    @State private var reminderDate = Calendar.current.startOfDay(for: .now)
    @State private var reminderTitle = ""
    @State private var reminderNote = ""
    @State private var isLoading = true
    @State private var isSearching = false
    @State private var isSavingLink = false
    @State private var isSavingReminder = false
    @State private var errorMessage: String?

    private let relationships = [
        ("related", "Related to"),
        ("payment-for", "Payment for"),
        ("warranty-for", "Warranty for"),
        ("evidence-for", "Evidence for"),
        ("supersedes", "Supersedes"),
    ]

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                        Button("Retry") { Task { await loadConnections() } }
                    }
                }

                Section {
                    TextField("Search documents", text: $candidateQuery)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Search for a document to link")

                    if candidateQuery.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 {
                        if isSearching {
                            ProgressView("Searching documents…")
                        } else if candidates.isEmpty {
                            Text("No matching documents")
                                .foregroundStyle(.secondary)
                        } else {
                            ForEach(candidates) { candidate in
                                Button {
                                    selectedCandidateUUID = candidate.uuid
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(documentDisplayName(candidate.title, filename: candidate.originalFilename))
                                                .foregroundStyle(.primary)
                                            if hasTitle(candidate.title) {
                                                Text(candidate.originalFilename)
                                                    .font(.caption)
                                                    .foregroundStyle(.secondary)
                                            }
                                        }
                                        Spacer()
                                        if selectedCandidateUUID == candidate.uuid {
                                            Image(systemName: "checkmark")
                                                .foregroundStyle(Color.accentColor)
                                        }
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }

                            Picker("Relationship", selection: $relationship) {
                                ForEach(relationships, id: \.0) { value, label in
                                    Text(label).tag(value)
                                }
                            }

                            Button {
                                Task { await addLink() }
                            } label: {
                                if isSavingLink {
                                    ProgressView("Adding link…")
                                } else {
                                    Label("Add link", systemImage: "link.badge.plus")
                                }
                            }
                            .disabled(selectedCandidateUUID.isEmpty || isSavingLink)
                        }
                    } else {
                        Text("Search by title or filename. Enter at least two characters.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                } header: {
                    Text("Add a related document")
                }

                Section("Linked documents") {
                    if isLoading {
                        ProgressView("Loading links…")
                    } else if links.isEmpty {
                        Text("No linked documents yet")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(links) { link in
                            NavigationLink {
                                DocumentView(
                                    document: link.linkedDocument.documentSummary(),
                                    serverURL: serverURL,
                                    currentUserUUID: currentUserUUID
                                )
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(linkRelationLabel(link))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(documentDisplayName(link.linkedDocument.title, filename: link.linkedDocument.originalFilename))
                                        .foregroundStyle(.primary)
                                    if hasTitle(link.linkedDocument.title) {
                                        Text(link.linkedDocument.originalFilename)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.vertical, 3)
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    Task { await removeLink(link) }
                                } label: {
                                    Label("Remove", systemImage: "link.badge.minus")
                                }
                            }
                        }
                    }
                }

                Section {
                    TextField("Reminder", text: $reminderTitle)
                        .textInputAutocapitalization(.sentences)
                    DatePicker("Remind me on", selection: $reminderDate, displayedComponents: .date)
                    TextField("Note (optional)", text: $reminderNote, axis: .vertical)
                        .lineLimit(2...4)
                    Button {
                        Task { await addReminder() }
                    } label: {
                        if isSavingReminder {
                            ProgressView("Adding reminder…")
                        } else {
                            Label("Add reminder", systemImage: "bell.badge.plus")
                        }
                    }
                    .disabled(reminderTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSavingReminder)
                } header: {
                    Text("Create a reminder")
                }

                Section("Document reminders") {
                    if isLoading {
                        ProgressView("Loading reminders…")
                    } else if reminders.isEmpty {
                        Text("No reminders for this document")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(reminders) { reminder in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(reminder.title)
                                    .font(.body.weight(.medium))
                                    .strikethrough(reminder.completed)
                                HStack(spacing: 6) {
                                    Text(Self.displayDate(reminder.reminderDate))
                                    if isOverdue(reminder) {
                                        Text("Overdue")
                                            .fontWeight(.semibold)
                                    }
                                    if reminder.completed {
                                        Text("Completed")
                                    }
                                }
                                .font(.caption)
                                .foregroundStyle(isOverdue(reminder) ? .red : .secondary)
                                if !reminder.note.isEmpty {
                                    Text(reminder.note)
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .padding(.vertical, 3)
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button {
                                    Task { await setReminder(reminder, completed: !reminder.completed) }
                                } label: {
                                    Label(
                                        reminder.completed ? "Reopen" : "Complete",
                                        systemImage: reminder.completed ? "arrow.uturn.backward" : "checkmark"
                                    )
                                }
                                .tint(reminder.completed ? .orange : .green)

                                Button(role: .destructive) {
                                    Task { await removeReminder(reminder) }
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                            }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Links & reminders")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
            .refreshable { await loadConnections() }
            .task { await loadConnections() }
            .task(id: candidateQuery) { await searchCandidates() }
        }
    }

    @MainActor
    private func loadConnections() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        async let fetchedLinks = BinderAPI.shared.documentLinks(serverURL: serverURL, documentUUID: document.uuid)
        async let fetchedReminders = BinderAPI.shared.documentReminders(serverURL: serverURL, documentUUID: document.uuid)
        do {
            links = try await fetchedLinks
            reminders = try await fetchedReminders
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func searchCandidates() async {
        let query = candidateQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        selectedCandidateUUID = ""
        candidates = []
        guard query.count >= 2 else {
            isSearching = false
            return
        }
        isSearching = true
        defer { isSearching = false }
        do {
            try await Task.sleep(for: .milliseconds(250))
            let results = try await BinderAPI.shared.documentLinkCandidates(
                serverURL: serverURL,
                documentUUID: document.uuid,
                query: query
            )
            guard !Task.isCancelled, candidateQuery.trimmingCharacters(in: .whitespacesAndNewlines) == query else { return }
            candidates = results
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func addLink() async {
        guard !selectedCandidateUUID.isEmpty else { return }
        isSavingLink = true
        errorMessage = nil
        defer { isSavingLink = false }
        do {
            links = try await BinderAPI.shared.addDocumentLink(
                serverURL: serverURL,
                documentUUID: document.uuid,
                targetDocumentUUID: selectedCandidateUUID,
                relationship: relationship
            )
            candidateQuery = ""
            selectedCandidateUUID = ""
            candidates = []
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func removeLink(_ link: BinderDocumentLink) async {
        errorMessage = nil
        do {
            try await BinderAPI.shared.removeDocumentLink(
                serverURL: serverURL,
                documentUUID: document.uuid,
                linkUUID: link.uuid
            )
            links.removeAll { $0.uuid == link.uuid }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func addReminder() async {
        let title = reminderTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        isSavingReminder = true
        errorMessage = nil
        defer { isSavingReminder = false }
        do {
            _ = try await BinderAPI.shared.addDocumentReminder(
                serverURL: serverURL,
                documentUUID: document.uuid,
                reminderDate: Self.apiDate(reminderDate),
                title: title,
                note: reminderNote.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            reminderTitle = ""
            reminderNote = ""
            reminderDate = Calendar.current.startOfDay(for: .now)
            reminders = try await BinderAPI.shared.documentReminders(
                serverURL: serverURL,
                documentUUID: document.uuid
            )
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func setReminder(_ reminder: BinderDocumentReminder, completed: Bool) async {
        errorMessage = nil
        do {
            let updated = try await BinderAPI.shared.setDocumentReminderCompleted(
                serverURL: serverURL,
                reminderUUID: reminder.uuid,
                completed: completed
            )
            if let index = reminders.firstIndex(where: { $0.uuid == reminder.uuid }) {
                reminders[index] = updated
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func removeReminder(_ reminder: BinderDocumentReminder) async {
        errorMessage = nil
        do {
            try await BinderAPI.shared.removeDocumentReminder(serverURL: serverURL, reminderUUID: reminder.uuid)
            reminders.removeAll { $0.uuid == reminder.uuid }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func linkRelationLabel(_ link: BinderDocumentLink) -> String {
        switch (link.direction, link.relationship) {
        case (_, "related"): "Related to"
        case ("incoming", "payment-for"): "Paid by"
        case ("incoming", "warranty-for"): "Has warranty"
        case ("incoming", "evidence-for"): "Supported by"
        case ("incoming", "supersedes"): "Superseded by"
        case (_, "payment-for"): "Payment for"
        case (_, "warranty-for"): "Warranty for"
        case (_, "evidence-for"): "Evidence for"
        case (_, "supersedes"): "Supersedes"
        default: "Related to"
        }
    }

    private func documentDisplayName(_ title: String?, filename: String) -> String {
        guard let title else { return filename }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmedTitle.isEmpty ? filename : trimmedTitle
    }

    private func hasTitle(_ title: String?) -> Bool {
        !(title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    private func isOverdue(_ reminder: BinderDocumentReminder) -> Bool {
        !reminder.completed && reminder.reminderDate < Self.apiDate(.now)
    }

    private static func apiDate(_ date: Date) -> String {
        let components = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", components.year ?? 0, components.month ?? 0, components.day ?? 0)
    }

    private static func displayDate(_ value: String) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        guard let date = formatter.date(from: value) else { return value }
        return date.formatted(date: .abbreviated, time: .omitted)
    }
}

