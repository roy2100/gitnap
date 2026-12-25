import AppKit
import Foundation
import MacWebShell

private func backendRequest(
    baseURL: String,
    token: String,
    path: String,
    method: String = "GET",
    body: [String: Any]? = nil
) async throws -> Data {
    guard let url = URL(string: baseURL + path) else {
        throw URLError(.badURL)
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.timeoutInterval = 5.0
    if !token.isEmpty {
        req.setValue(token, forHTTPHeaderField: "X-MacWebShell-Token")
    }
    if let body {
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, resp) = try await URLSession.shared.data(for: req)
    if let http = resp as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let errMsg = json["error"] as? String {
            throw NSError(domain: "GitNap", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: errMsg])
        }
        throw NSError(domain: "GitNap", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "HTTP \(http.statusCode)"])
    }
    return data
}

@MainActor
func startGitNap() {
    let app = MacWebApp(config: AppConfig(
        name: "GitNap",
        window: WindowConfig(
            title: "GitNap",
            width: 1200,
            height: 780,
            minWidth: 840,
            minHeight: 540,
            hideTitle: true,
            hideOnClose: true,
            backgroundColor: RGBColor(r: 255, g: 255, b: 255),
            resizeDebounceMs: 300,
            frameAutosaveName: "GitNapMainWindow"
        ),
        backend: BackendConfig(
            executableName: "gitnap-core",
            healthPath: "/healthz"
        )
    ))

    func triggerExternal(title: String, action: String) {
        guard let backend = app.backendProcess else { return }
        let baseURL = backend.baseURL
        let token = backend.token
        Task {
            do {
                _ = try await backendRequest(
                    baseURL: baseURL,
                    token: token,
                    path: "/api/shell/open-external",
                    method: "POST",
                    body: ["action": action]
                )
            } catch {
                await MainActor.run {
                    app.windowController?.presentErrorAlert(title: title, message: error.localizedDescription)
                }
            }
        }
    }

    app.customMenus = [
        (title: "Repository", build: { menu in
            menu.addItem("Open in Terminal", shortcut: MenuShortcut("`", modifiers: [.control])) {
                triggerExternal(title: "Open in Terminal", action: "terminal")
            }
            menu.addItem("Show in Finder", shortcut: MenuShortcut("f", modifiers: [.command, .shift])) {
                triggerExternal(title: "Show in Finder", action: "finder")
            }
            menu.addItem("Open in Visual Studio Code", shortcut: MenuShortcut("a", modifiers: [.command, .shift])) {
                triggerExternal(title: "Open in Visual Studio Code", action: "vscode")
            }
            menu.addItem("Open in Remote", shortcut: MenuShortcut("o", modifiers: [.command, .shift])) {
                triggerExternal(title: "Open in Remote", action: "remote")
            }
        }),
    ]

    app.onWindowResize = { width, height in
        guard let backend = app.backendProcess else { return }
        let baseURL = backend.baseURL
        let token = backend.token
        Task {
            _ = try? await backendRequest(
                baseURL: baseURL,
                token: token,
                path: "/api/shell/window-size",
                method: "POST",
                body: ["width": width, "height": height]
            )
        }
    }

    app.run()
}

MainActor.assumeIsolated {
    startGitNap()
}
