// La ventana de Colmena en el Mac: una app propia (WebKit del sistema) con su icono en el Dock, en vez de otra ventana
// de Chrome. Al abrir llama a launcher/colmena-mac.sh, que levanta el servidor o usa el que ya corre. Al cerrarla, el
// servidor se apaga solo a los 3 minutos. La compila launcher/instalar-mac.sh; la carpeta queda en Info.plist.
import Cocoa
import WebKit

let raiz = Bundle.main.infoDictionary?["ColmenaRaiz"] as? String ?? ""

final class Ventana: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var ventana: NSWindow!
    var web: WKWebView!
    var oficina: URL?
    var arrancando = false

    func applicationDidFinishLaunching(_ n: Notification) {
        NSApp.mainMenu = menu()
        let conf = WKWebViewConfiguration()
        conf.preferences.isElementFullscreenEnabled = true
        web = WKWebView(frame: .zero, configuration: conf)
        web.navigationDelegate = self
        web.uiDelegate = self
        let pantalla = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        ventana = NSWindow(contentRect: pantalla.insetBy(dx: pantalla.width * 0.06, dy: pantalla.height * 0.05),
                           styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        ventana.title = "Colmena"
        ventana.appearance = NSAppearance(named: .darkAqua)
        ventana.backgroundColor = NSColor(red: 0.08, green: 0.08, blue: 0.11, alpha: 1)
        ventana.titlebarAppearsTransparent = true
        web.underPageBackgroundColor = ventana.backgroundColor
        ventana.minSize = NSSize(width: 480, height: 480)
        ventana.contentView = web
        ventana.isReleasedWhenClosed = false
        ventana.tabbingMode = .disallowed
        ventana.setFrameUsingName("principal")
        ventana.setFrameAutosaveName("principal")
        ventana.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        arrancar()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }

    // MARK: arranque del servidor

    @objc func arrancar() {
        if arrancando { return }
        arrancando = true
        mostrar("Abriendo Colmena…", "La primera vez tarda un poco más.")
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process(), direccion = Pipe(), motivo = Pipe()
            p.executableURL = URL(fileURLWithPath: "/bin/bash")
            p.arguments = [raiz + "/launcher/colmena-mac.sh"]
            p.environment = ProcessInfo.processInfo.environment.merging(["COLMENA_NAVEGADOR": "ninguno"]) { $1 }
            p.standardOutput = direccion
            p.standardError = motivo
            var url: URL?, texto = ""
            do {
                try p.run()
                let salida = String(data: direccion.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
                texto = String(data: motivo.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
                p.waitUntilExit()
                if p.terminationStatus == 0 { url = URL(string: salida.trimmingCharacters(in: .whitespacesAndNewlines)) }
            } catch { texto = "No encuentro Colmena en \(raiz). Si moviste la carpeta, instálala otra vez: npm run instalar:mac" }
            DispatchQueue.main.async {
                self.arrancando = false
                if let url {
                    self.oficina = url
                    self.web.load(URLRequest(url: url, cachePolicy: .reloadRevalidatingCacheData))
                } else {
                    let ultima = texto.split(separator: "\n").last.map(String.init) ?? "El servidor no arrancó."
                    self.mostrar("No se pudo abrir", ultima.replacingOccurrences(of: "Colmena: ", with: ""), reintentar: true)
                }
            }
        }
    }

    func mostrar(_ titulo: String, _ texto: String, reintentar: Bool = false) {
        func limpio(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        }
        web.loadHTMLString("""
        <!doctype html><meta charset="utf-8"><style>
        html{height:100%;background:#14151c;color:#f5f1e6;font:16px -apple-system}
        body{height:100%;margin:0;display:grid;place-content:center;text-align:center;gap:12px}
        h1{font-size:22px;font-weight:600;margin:0}p{margin:0 auto;max-width:34em;line-height:1.5;color:#b5b2a8}
        a{justify-self:center;margin-top:8px;background:#f2c14e;color:#14151c;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:8px}
        </style><h1>\(limpio(titulo))</h1><p>\(limpio(texto))</p>\(reintentar ? "<a href='colmena:reintentar'>Intentar otra vez</a>" : "")
        """, baseURL: nil)
    }

    // MARK: navegación

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = a.request.url else { return decisionHandler(.allow) }
        if u.scheme == "colmena" { decisionHandler(.cancel); arrancar(); return }
        let propia = ["about", "blob", "data"].contains(u.scheme ?? "") || (u.host == oficina?.host && u.port == oficina?.port)
        if !propia, a.navigationType == .linkActivated { afuera(u) }
        decisionHandler(propia ? .allow : .cancel)
    }

    /// un enlace de fuera se abre en el navegador de siempre
    func afuera(_ u: URL) { if ["http", "https"].contains(u.scheme ?? "") { NSWorkspace.shared.open(u) } }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        if (e as NSError).code == NSURLErrorCancelled { return }
        mostrar("Colmena se cerró", "El servidor no está respondiendo.", reintentar: true)
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { arrancar() }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url { if u.host == oficina?.host { w.load(a.request) } else { afuera(u) } }
        return nil
    }

    // MARK: menú (sin él no funcionan ⌘C, ⌘V, ⌘Z ni ⌘Q)

    func menu() -> NSMenu {
        let barra = NSMenu()
        func sub(_ t: String, _ items: [NSMenuItem]) {
            let i = NSMenuItem(), m = NSMenu(title: t)
            items.forEach(m.addItem); i.submenu = m; barra.addItem(i)
        }
        func op(_ t: String, _ s: Selector, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: s, keyEquivalent: k); i.keyEquivalentModifierMask = mods; return i
        }
        sub("Colmena", [op("Acerca de Colmena", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), .separator(),
                        op("Ocultar Colmena", #selector(NSApplication.hide(_:)), "h"), .separator(),
                        op("Salir de Colmena", #selector(NSApplication.terminate(_:)), "q")])
        // ⌘Z no va en el menú: lo maneja la página (deshacer en Pendientes)
        sub("Edición", [op("Cortar", #selector(NSText.cut(_:)), "x"), op("Copiar", #selector(NSText.copy(_:)), "c"),
                        op("Pegar", #selector(NSText.paste(_:)), "v"), op("Seleccionar todo", #selector(NSText.selectAll(_:)), "a")])
        sub("Ventana", [op("Recargar", #selector(arrancar), "r"), op("Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m"),
                        op("Pantalla completa", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
                        op("Cerrar", #selector(NSWindow.performClose(_:)), "w")])
        return barra
    }
}

let app = NSApplication.shared
let delegado = Ventana()
app.delegate = delegado
app.setActivationPolicy(.regular)
app.run()
