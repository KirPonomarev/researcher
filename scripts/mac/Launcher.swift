import AppKit
import Foundation
import WebKit

// The app window and the loopback server share one lifetime.
final class Launcher: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private let server = Process()
    private let parent = Pipe()
    private let output = Pipe()
    private var web: WKWebView!
    private var verified = false
    private var window: NSWindow!
    private var address: URL?
    private var stopping = false
    private let smoke = CommandLine.arguments.contains("--self-test")
    private var directory: URL!

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let fm = FileManager.default
            guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
            let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                     appropriateFor: nil, create: true)
            directory = smoke ? fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                              : support.appendingPathComponent("Researcher")
            try fm.createDirectory(at: directory, withIntermediateDirectories: true,
                                   attributes: [.posixPermissions: 0o700])
            prepareWebView()
            server.currentDirectoryURL = resources
            server.executableURL = resources.appendingPathComponent("bin/node")
            server.arguments = ["scripts/serve.mjs", "--research", "--desktop"]
            server.environment = ["RESEARCHER_HOME": directory.path, "RESEARCHER_PORT": smoke ? "0" : "4187",
                                  "HOME": fm.homeDirectoryForCurrentUser.path,"TMPDIR": fm.temporaryDirectory.path,
                                  "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"]
            server.standardInput = parent
            server.standardOutput = output
            server.terminationHandler = { [weak self] _ in
                DispatchQueue.main.async {
                    guard let self, !self.stopping else { return }
                    self.fail("Не удалось запустить локальное приложение. Проверьте, свободен ли порт 4187.")
                }
            }
            try server.run()
            DispatchQueue.global().async { [weak self] in
                guard let self else { return }
                let line = String(decoding: self.output.fileHandleForReading.availableData, as: UTF8.self)
                let value = line.components(separatedBy: " · ").last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                DispatchQueue.main.async { self.ready(value) }
            }
        } catch { fail(error.localizedDescription) }
    }

    private func ready(_ value: String) {
        guard let url = URL(string: value), url.scheme == "http", url.host == "127.0.0.1",
              url.port != nil, server.isRunning else { return }
        address = url
        web.load(URLRequest(url: url))
        if smoke {
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
                if !self.verified { self.fail("WebKit не завершил проверку поиска и выгрузки отчёта.") }
            }
        }
    }

    private func prepareWebView() {
        let config = WKWebViewConfiguration()
        if smoke { config.websiteDataStore = .nonPersistent() }
        config.userContentController.add(self, name: "printReport")
        let frame = NSRect(x: 0, y: 0, width: 1140, height: 780)
        web = WKWebView(frame: frame, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        if smoke { return }

        let menu = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: title)
            item.submenu = sub
            return sub
        }
        let appMenu = submenu("Ресерчер")
        appMenu.addItem(withTitle: "Завершить Ресерчер", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = submenu("Файл")
        file.addItem(withTitle: "Открыть в браузере", action: #selector(openBrowser), keyEquivalent: "b").target = self
        file.addItem(withTitle: "Папка дел", action: #selector(revealFolder), keyEquivalent: "").target = self
        file.addItem(.separator())
        file.addItem(withTitle: "Печать…", action: #selector(printPage), keyEquivalent: "p").target = self
        file.addItem(withTitle: "Закрыть окно", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = submenu("Правка")
        edit.addItem(withTitle: "Отменить", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Повторить", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Вырезать", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Копировать", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Вставить", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Выделить всё", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let nav = submenu("Переход")
        nav.addItem(withTitle: "Назад", action: #selector(back), keyEquivalent: "[").target = self
        nav.addItem(withTitle: "Вперёд", action: #selector(forward), keyEquivalent: "]").target = self
        nav.addItem(withTitle: "Обновить", action: #selector(reload), keyEquivalent: "r").target = self
        NSApp.mainMenu = menu

        window = NSWindow(contentRect: frame,
            styleMask: [.titled,.closable,.miniaturizable,.resizable], backing: .buffered, defer: false)
        window.title = "Ресерчер"
        window.contentMinSize = NSSize(width: 400, height: 440)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("ResearcherSearch")
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func back() { web.goBack() }
    @objc private func forward() { web.goForward() }
    @objc private func reload() { web.reload() }
    @objc private func revealFolder() { NSWorkspace.shared.open(directory) }
    @objc private func openBrowser() {
        if let page = web.url, local(page) { NSWorkspace.shared.open(page) }
        else if let address { NSWorkspace.shared.open(address) }
    }

    @objc private func printPage() {
        guard !smoke, window.attachedSheet == nil else { return }
        let job = web.printOperation(with: .shared)
        job.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }

    private func local(_ url: URL?) -> Bool {
        guard let address, let url else { return false }
        return url.scheme == address.scheme && url.host == address.host && url.port == address.port &&
            url.user == nil && url.password == nil
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "printReport", message.frameInfo.isMainFrame,
              local(message.frameInfo.request.url) else { return }
        printPage()
    }

    // Only the bundled loopback app can occupy this window. Publications and
    // PDF originals open separately, after an explicit click on their link.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "blob", let address, url.absoluteString.hasPrefix("blob:" + address.absoluteString + "/"),
           local(action.sourceFrame.request.url) {
            decisionHandler(.download)
            return
        }
        if local(url), action.targetFrame?.isMainFrame == true, ["", "/", "/index.html", "/desk"].contains(url.path) {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if !smoke, action.navigationType == .linkActivated, local(action.sourceFrame.request.url),
           (url.scheme == "https" || (local(url) && url.path.hasPrefix("/api/original/"))) {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard !smoke, frame.isMainFrame, local(frame.request.url) else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { answer in completionHandler(answer == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        if smoke {
            completionHandler(directory.appendingPathComponent("answer-test.txt"))
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { completionHandler(nil); return }
            // WebKit requires a new file. Never delete an existing export.
            guard !FileManager.default.fileExists(atPath: url.path) else {
                completionHandler(nil)
                self.notice("Файл уже существует. Выберите другое имя.")
                return
            }
            completionHandler(url)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard smoke, !verified, let address else { return }
        guard let report = try? String(contentsOf: directory.appendingPathComponent("answer-test.txt"), encoding: .utf8),
              report.contains("санитар леса"), report.contains("Редакция") else {
            fail("WebKit не сохранил текст отчёта.")
            return
        }
        verified = true
        print(address.absoluteString)
        fflush(stdout)
        DispatchQueue.global().async {
            _ = FileHandle.standardInput.availableData
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { notice(error.localizedDescription) }
    }

    private func notice(_ message: String) {
        if smoke { fail(message); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.beginSheetModal(for: window)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { notice(error.localizedDescription) }
    }

    // Exercise the real WebKit page on an ephemeral port and store before
    // signalling readiness to the external API and Chrome checks.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smoke, !verified else { return }
        let check = """
            const ready = () => document.querySelector('#question') && document.querySelector('[data-ask="example"]');
            const failed = () => document.querySelector('#app-status')?.textContent === 'Ошибка загрузки';
            if (!ready() && !failed()) await new Promise(resolve => {
                const observer = new MutationObserver(() => {
                    if (ready() || failed()) {
                        observer.disconnect();
                        resolve();
                    }
                });
                observer.observe(document.body, { childList: true, subtree: true });
            });
            if (!ready()) return document.querySelector('#view-root')?.textContent.slice(0, 400) || false;
            ready().click();
            if (!document.querySelector('#answer-title')?.textContent || !document.querySelector('.ask-citations button')) return false;
            document.querySelector('[data-ask="report"]').click();
            document.querySelector('[data-ask="save"]').click();
            return true;
            """
        webView.callAsyncJavaScript(check, arguments: [:], in: nil, in: .page) { result in
            guard (try? result.get() as? Bool) == true else {
                self.fail("Не удалось проверить поиск в WebKit. " + String(describing: result))
                return
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "printReport")
        try? parent.fileHandleForWriting.close()
        if server.isRunning { server.terminate(); server.waitUntilExit() }
        if smoke, let directory { try? FileManager.default.removeItem(at: directory) }
    }

    private func fail(_ message: String) {
        if smoke { fputs(message + "\n",stderr); exit(1) }
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
    }
}
let app = NSApplication.shared
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(CommandLine.arguments.contains("--self-test") ? .prohibited : .regular)
app.run()
