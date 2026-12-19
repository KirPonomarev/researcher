import AppKit
import Foundation

// A small native lifecycle owner. Closing the window stops the loopback
// process. Browser-side imports can resume from SQLite checkpoints.
final class Launcher: NSObject, NSApplicationDelegate {
    private let server = Process()
    private let parent = Pipe()
    private let output = Pipe()
    private let status = NSTextField(labelWithString: "Открываем локальную базу…")
    private let launch = NSButton(title: "Лаборатория", target: nil, action: nil)
    private let desk = NSButton(title: "Пульт журналиста", target: nil, action: nil)
    private var window: NSWindow!
    private var address: URL?
    private var stopping = false
    private var smoke = CommandLine.arguments.contains("--self-test")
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
            if !smoke { showWindow() }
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
        if smoke {
            print(url.absoluteString)
            fflush(stdout)
            DispatchQueue.global().async {
                _ = FileHandle.standardInput.availableData
                DispatchQueue.main.async { NSApp.terminate(nil) }
            }
            return
        }
        status.stringValue = "Работает на этом Mac · " + value
        launch.isEnabled = true
        desk.isEnabled = true
        openLab()
    }

    @objc private func openLab() {
        if let address { NSWorkspace.shared.open(address) }
    }

    @objc private func openDesk() {
        if let address { NSWorkspace.shared.open(address.appendingPathComponent("desk")) }
    }

    @objc private func revealFolder() {
        NSWorkspace.shared.open(directory)
    }

    private func showWindow() {
        let menu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Завершить Ресерчер", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(withTitle: "Ресерчер", action: nil, keyEquivalent: "").submenu = appMenu
        NSApp.mainMenu = menu
        window = NSWindow(contentRect: NSRect(x:0,y:0,width:540,height:238),
                          styleMask: [.titled,.closable,.miniaturizable], backing: .buffered, defer: false)
        window.title = "Ресерчер"
        window.isReleasedWhenClosed = false
        let heading = NSTextField(labelWithString: "Исследовательская лаборатория")
        heading.font = .systemFont(ofSize: 21, weight: .semibold)
        let note = NSTextField(wrappingLabelWithString: "Документы остаются на Mac. Закрытие этого окна остановит поиск по расписанию и локальный процесс.")
        note.textColor = .secondaryLabelColor
        launch.target = self
        launch.action = #selector(openLab)
        launch.isEnabled = false
        launch.keyEquivalent = "\r"
        desk.target = self
        desk.action = #selector(openDesk)
        desk.isEnabled = false
        let folder = NSButton(title: "Папка дел", target: self, action: #selector(revealFolder))
        let actions = NSStackView(views:[launch, desk, folder])
        let content = NSStackView(views:[heading,status,note,actions])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 16
        content.translatesAutoresizingMaskIntoConstraints = false
        let root = window.contentView!
        root.addSubview(content)
        NSLayoutConstraint.activate([content.leadingAnchor.constraint(equalTo:root.leadingAnchor,constant:28),
            content.trailingAnchor.constraint(equalTo:root.trailingAnchor,constant:-28),
            content.centerYAnchor.constraint(equalTo:root.centerYAnchor),note.widthAnchor.constraint(equalTo:content.widthAnchor)])
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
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
