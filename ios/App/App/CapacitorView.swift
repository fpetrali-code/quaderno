import SwiftUI
import UIKit
import Capacitor
import Speech

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        QuadernoViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// Il codice nativo di Quaderno: condivisione dei file e comandi della Apple Pencil.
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
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speechLocales", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise)
    ]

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
}
