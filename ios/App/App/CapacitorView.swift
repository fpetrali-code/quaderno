import SwiftUI
import UIKit
import Capacitor
import AuthenticationServices
import Speech
import Vision
import Translation
#if canImport(FoundationModels)
import FoundationModels
#endif

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        QuadernoViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// Il codice nativo di GrafiteNote: condivisione, Apple Pencil, trascrizione, lettura della scrittura, traduzione e Apple Intelligence.
// Sta in questo file perché è già nel progetto Xcode (un file nuovo andrebbe aggiunto a project.pbxproj).
class QuadernoViewController: CAPBridgeViewController, UIPencilInteractionDelegate {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(QuadernoPlugin())
        let pencil = UIPencilInteraction()
        pencil.delegate = self
        view.addInteraction(pencil)
    }

    // Rispetta la scelta fatta in Impostazioni > Apple Pencil; le altre azioni non hanno un equivalente nell'app.
    private func send(_ preferred: UIPencilPreferredAction) {
        let action: String
        switch preferred {
        case .switchEraser: action = "eraser"
        case .switchPrevious: action = "previous"
        default: return
        }
        bridge?.triggerWindowJSEvent(eventName: "pencilaction", data: "{\"action\":\"\(action)\"}")
    }

    // iPadOS fino a 17.4 (su 17.5+ il sistema chiama i metodi sotto)
    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        send(UIPencilInteraction.preferredTapAction)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        send(UIPencilInteraction.preferredTapAction)
    }

    // pressione laterale della Pencil Pro
    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended { send(UIPencilInteraction.preferredSqueezeAction) }
    }
}

// Dalla pagina: window.Capacitor.nativePromise('Quaderno', 'share', { name, data }) con data in base64.
@objc(QuadernoPlugin)
public class QuadernoPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "QuadernoPlugin"
    public let jsName = "Quaderno"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "appInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "webAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "handoff", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeHandoff", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speechLocales", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "aiStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ask", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "translate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "icloudCheck", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "icloudList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "icloudAppend", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "icloudCommit", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "icloudRead", returnType: CAPPluginReturnPromise)
    ]

    // Versione e build, per le Impostazioni.
    @objc func appInfo(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary
        call.resolve(["version": info?["CFBundleShortVersionString"] as? String ?? "?", "build": info?["CFBundleVersion"] as? String ?? "?"])
    }

    @objc func share(_ call: CAPPluginCall) {
        guard let base64 = call.getString("data"), let data = Data(base64Encoded: base64) else {
            return call.reject("file mancante")
        }
        let name = (call.getString("name") ?? "quaderno.pdf").replacingOccurrences(of: "/", with: "-")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do {
            try data.write(to: url, options: .atomic)
        } catch {
            return call.reject("impossibile preparare il file", nil, error)
        }
        DispatchQueue.main.async { [weak self] in
            guard let vc = self?.bridge?.viewController else { return call.reject("app non pronta") }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let pop = sheet.popoverPresentationController { // su iPad il foglio è un popover: parte dal pulsante Esporta in alto a destra
                pop.sourceView = vc.view
                pop.sourceRect = CGRect(x: vc.view.bounds.maxX - 70, y: vc.view.safeAreaInsets.top + 44, width: 1, height: 1)
                pop.permittedArrowDirections = .up
            }
            sheet.completionWithItemsHandler = { _, _, _, _ in call.resolve() }
            vc.present(sheet, animated: true)
        }
    }

    // Handoff: annuncia il quaderno aperto. Sul Mac si apre con l'app se è installata, altrimenti nel browser (webpageURL).
    static let activityType = "it.golduck.grafitenote.nota"
    private static weak var shared: QuadernoPlugin?
    private static var received: String?
    private var activity: NSUserActivity?

    override public func load() { QuadernoPlugin.shared = self }

    @objc func handoff(_ call: CAPPluginCall) {
        let url = URL(string: call.getString("url") ?? ""), title = call.getString("title")
        DispatchQueue.main.async { [weak self] in
            self?.activity?.invalidate()
            self?.activity = nil
            if let url = url {
                let a = NSUserActivity(activityType: QuadernoPlugin.activityType)
                a.title = title
                a.webpageURL = url
                a.isEligibleForHandoff = true
                a.becomeCurrent()
                self?.activity = a
            }
            call.resolve()
        }
    }

    // Quaderno in arrivo da un altro dispositivo: la pagina lo ritira quando è pronta, anche ad app appena aperta.
    static func receive(_ activity: NSUserActivity) {
        received = activity.webpageURL?.absoluteString
        shared?.bridge?.triggerWindowJSEvent(eventName: "handoff", data: "{}")
    }

    @objc func takeHandoff(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(QuadernoPlugin.received.map { ["url": $0] } ?? [:])
            QuadernoPlugin.received = nil
        }
    }

    // ---------- backup in iCloud ----------

    // Una coda propria: preparare il contenitore o scaricare una copia può richiedere tempo.
    private let backupQueue = DispatchQueue(label: "it.golduck.grafitenote.backup", qos: .utility)

    private func onBackupQueue(_ call: CAPPluginCall, _ work: @escaping () throws -> [String: Any]) {
        backupQueue.async {
            do { call.resolve(try work()) } catch { call.reject(error.localizedDescription, nil, error) }
        }
    }

    @objc func icloudCheck(_ call: CAPPluginCall) {
        onBackupQueue(call) {
            _ = try BackupFolder.iCloud()
            return [:]
        }
    }

    @objc func icloudList(_ call: CAPPluginCall) {
        onBackupQueue(call) {
            let format = ISO8601DateFormatter()
            return ["files": try BackupFolder.iCloud().list().map { ["name": $0.name, "size": $0.size, "date": format.string(from: $0.date)] }]
        }
    }

    // Un quaderno con registrazioni può pesare centinaia di MB: arriva a pezzi in un file temporaneo
    // e passa in iCloud solo quando è completo (icloudCommit).
    private func uploadURL(_ call: CAPPluginCall) throws -> URL {
        guard let id = UUID(uuidString: call.getString("upload") ?? "") else { throw BackupFolder.Failure.invalidName }
        return FileManager.default.temporaryDirectory.appendingPathComponent("backup-\(id.uuidString)")
    }

    @objc func icloudAppend(_ call: CAPPluginCall) {
        guard let data = Data(base64Encoded: call.getString("data") ?? "") else { return call.reject("dati mancanti") }
        onBackupQueue(call) { [weak self] in
            guard let url = try self?.uploadURL(call) else { return [:] }
            if !FileManager.default.fileExists(atPath: url.path) { try Data().write(to: url) }
            let file = try FileHandle(forWritingTo: url)
            defer { try? file.close() }
            do {
                try file.seekToEnd()
                try file.write(contentsOf: data)
            } catch {
                try? FileManager.default.removeItem(at: url) // tipicamente spazio finito: non lasciare il pezzo incompleto
                throw error
            }
            return [:]
        }
    }

    @objc func icloudCommit(_ call: CAPPluginCall) {
        onBackupQueue(call) { [weak self] in
            guard let url = try self?.uploadURL(call) else { return [:] }
            defer { try? FileManager.default.removeItem(at: url) }
            try BackupFolder.iCloud().store(url, as: call.getString("name") ?? "", replacing: call.getString("previous"))
            return [:]
        }
    }

    // Restituisce il percorso di una copia temporanea, che la pagina legge direttamente.
    @objc func icloudRead(_ call: CAPPluginCall) {
        onBackupQueue(call) {
            let copy = FileManager.default.temporaryDirectory.appendingPathComponent("ripristino.grafitenote")
            try BackupFolder.iCloud().copy(call.getString("name") ?? "", to: copy)
            return ["path": copy.absoluteString]
        }
    }

    private var authSession: ASWebAuthenticationSession?

    // Accesso a Google e Microsoft nella finestra di sistema: dentro la pagina dell'app Google lo rifiuta.
    @objc func webAuth(_ call: CAPPluginCall) {
        guard let url = URL(string: call.getString("url") ?? ""), let scheme = call.getString("scheme") else {
            return call.reject("indirizzo di accesso mancante")
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return call.reject("app non pronta") }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { back, error in
                if let back = back { call.resolve(["url": back.absoluteString]) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { call.reject("accesso annullato") }
                else { call.reject(error?.localizedDescription ?? "accesso non riuscito", nil, error) }
            }
            session.presentationContextProvider = self
            self.authSession = session
            if !session.start() { call.reject("la finestra di accesso non si apre") }
        }
    }

    // Lingue del riconoscimento vocale di iPadOS, con il nome in italiano; offline = trascrive senza internet.
    @objc func speechLocales(_ call: CAPPluginCall) {
        let it = Locale(identifier: "it_IT")
        let list = SFSpeechRecognizer.supportedLocales().map { loc -> [String: Any] in
            let id = loc.identifier.replacingOccurrences(of: "_", with: "-")
            return ["id": id, "name": it.localizedString(forIdentifier: loc.identifier) ?? id,
                    "offline": SFSpeechRecognizer(locale: loc)?.supportsOnDeviceRecognition ?? false]
        }
        call.resolve(["locales": list])
    }

    private var task: SFSpeechRecognitionTask?

    // Trascrive un file audio (base64) nella lingua scelta. Sul dispositivo quando la lingua lo permette.
    // shortcut: le lingue senza riconoscimento offline passano dai server Apple, che si fermano a circa 1 minuto di audio; per registrazioni lunghe in quelle lingue servirebbe spezzare il file.
    @objc func transcribe(_ call: CAPPluginCall) {
        guard let base64 = call.getString("data"), let data = Data(base64Encoded: base64) else {
            return call.reject("audio mancante")
        }
        let ext = call.getString("ext") ?? "m4a"
        let lang = (call.getString("locale") ?? "it-IT").replacingOccurrences(of: "-", with: "_")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("trascrizione.\(ext)")
        do { try data.write(to: url, options: .atomic) } catch { return call.reject("impossibile leggere l'audio", nil, error) }

        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                return call.reject("permesso di riconoscimento vocale negato: attivalo in Impostazioni > GrafiteNote")
            }
            guard let rec = SFSpeechRecognizer(locale: Locale(identifier: lang)), rec.isAvailable else {
                return call.reject("riconoscimento vocale non disponibile per questa lingua")
            }
            let req = SFSpeechURLRecognitionRequest(url: url)
            req.shouldReportPartialResults = false
            req.addsPunctuation = true
            req.requiresOnDeviceRecognition = rec.supportsOnDeviceRecognition
            DispatchQueue.main.async { [weak self] in
                self?.task = rec.recognitionTask(with: req) { result, error in
                    if let result = result, result.isFinal {
                        call.resolve(["text": result.bestTranscription.formattedString, "offline": req.requiresOnDeviceRecognition])
                    } else if let error = error {
                        call.reject("trascrizione non riuscita: \(error.localizedDescription)")
                    }
                }
            }
        }
    }

    // Cosa offre questo iPad: llm = Apple Intelligence attiva (iPadOS 26, chip M1/A17 Pro o successivi), translate = traduttore di sistema (iPadOS 18).
    @objc func aiStatus(_ call: CAPPluginCall) {
        var llm = false, translate = false
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { llm = SystemLanguageModel.default.isAvailable }
        #endif
        if #available(iOS 18.0, *) { translate = true }
        call.resolve(["llm": llm, "translate": translate])
    }

    // Legge il testo (anche scritto a mano) da immagini JPEG in base64, una stringa per immagine. Tutto sul dispositivo.
    @objc func readText(_ call: CAPPluginCall) {
        let images = call.getArray("images", String.self) ?? []
        DispatchQueue.global(qos: .userInitiated).async {
            let pages = images.map { b64 -> String in
                guard let data = Data(base64Encoded: b64), let cg = UIImage(data: data)?.cgImage else { return "" }
                let req = VNRecognizeTextRequest()
                req.recognitionLevel = .accurate
                req.usesLanguageCorrection = true
                req.recognitionLanguages = ["it-IT", "en-US"]
                try? VNImageRequestHandler(cgImage: cg).perform([req])
                return (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
            }
            call.resolve(["pages": pages])
        }
    }

    // Riassunto o risposta a una domanda con il modello di Apple Intelligence, sul dispositivo.
    @objc func ask(_ call: CAPPluginCall) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            let istruzioni = [
                "riassunto": "Riassumi in italiano questi appunti. Usa punti elenco brevi, tieni nomi, date e numeri. Non inventare ciò che non c'è.",
                "domanda": "Rispondi in italiano alla domanda usando solo questi appunti. Se la risposta non c'è, dillo."
            ]
            guard let azione = call.getString("azione"), let istr = istruzioni[azione] else { return call.reject("azione sconosciuta") }
            // shortcut: il modello di Apple legge circa 4000 token in tutto, quindi taglio gli appunti a 6000 caratteri; per quaderni lunghi servirebbe riassumere a blocchi.
            var testo = call.getString("testo") ?? ""
            let cut = testo.count > 6000
            if cut { testo = String(testo.prefix(6000)) }
            let domanda = call.getString("domanda") ?? ""
            Task {
                do {
                    let session = LanguageModelSession(instructions: istr)
                    let r = try await session.respond(to: domanda.isEmpty ? "Appunti:\n\(testo)" : "Domanda: \(domanda)\n\nAppunti:\n\(testo)")
                    call.resolve(["text": r.content, "cut": cut])
                } catch {
                    call.reject("Apple Intelligence non ha risposto: \(error.localizedDescription)")
                }
            }
            return
        }
        #endif
        call.reject("Apple Intelligence non è disponibile su questo iPad")
    }

    // Traduce in italiano con il traduttore di sistema. La prima volta per una lingua iPadOS chiede di scaricarla.
    @objc func translate(_ call: CAPPluginCall) {
        guard #available(iOS 18.0, *) else { return call.reject("la traduzione richiede iPadOS 18 o successivo") }
        guard let text = call.getString("text"), !text.isEmpty else { return call.reject("testo mancante") }
        let from = Locale.Language(identifier: call.getString("from") ?? "en")
        DispatchQueue.main.async { [weak self] in
            guard let vc = self?.bridge?.viewController else { return call.reject("app non pronta") }
            // il traduttore funziona solo dentro una vista SwiftUI: ne aggiungo una invisibile e la tolgo a lavoro finito
            var host: UIHostingController<Traduttore>?
            let view = Traduttore(config: .init(source: from, target: Locale.Language(identifier: "it")), testo: text) { out, err in
                DispatchQueue.main.async {
                    host?.willMove(toParent: nil)
                    host?.view.removeFromSuperview()
                    host?.removeFromParent()
                    host = nil
                    if let out = out { call.resolve(["text": out]) }
                    else { call.reject("traduzione non riuscita: \(err?.localizedDescription ?? "errore sconosciuto")") }
                }
            }
            let h = UIHostingController(rootView: view)
            host = h
            h.view.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
            h.view.backgroundColor = .clear
            h.view.isUserInteractionEnabled = false
            vc.addChild(h)
            vc.view.addSubview(h.view)
            h.didMove(toParent: vc)
        }
    }
}

@available(iOS 18.0, *)
struct Traduttore: View {
    let config: TranslationSession.Configuration
    let testo: String
    let fine: (String?, Error?) -> Void

    var body: some View {
        Color.clear.translationTask(config) { session in
            do { fine(try await session.translate(testo).targetText, nil) }
            catch { fine(nil, error) }
        }
    }
}

extension QuadernoPlugin: ASWebAuthenticationPresentationContextProviding {
    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
