import SwiftUI
import WidgetKit

@main
struct AtriveoApp: App {
    var body: some Scene { WindowGroup { ProgressHome() } }
}
struct ProgressHome: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var snapshot = SharedStore.snapshot()
    @State private var signedIn = SharedStore.token() != nil
    @State private var busy = false
    @State private var error: String?
    @State private var signIn = SignIn()
    var body: some View {
        NavigationStack {
            List {
                Section {
                    if let snapshot, signedIn {
                        ProgressCard(snapshot: snapshot).frame(height: 150)
                        Text("Updated \(snapshot.fetchedAt.formatted())").font(.caption).foregroundStyle(.secondary)
                    } else {
                        Text("Your daily application progress, on your Home Screen.")
                    }
                    if let error { Text(error).font(.callout).foregroundStyle(.red).accessibilityAddTraits(.updatesFrequently) }
                    Button(signedIn ? "Refresh progress" : "Sign in with your Atriveo account") {
                        Task { await load(signingIn: !signedIn) }
                    }.disabled(busy)
                    if busy { ProgressView() }
                }
                Section("Add your widgets") {
                    Text("Touch and hold your Home Screen, tap Edit, then Add Widget. Search for Atriveo and choose the small or medium widget.")
                    Text("Your daily goal, colors and content follow your Atriveo Settings. iOS decides when widgets refresh.")
                        .font(.callout).foregroundStyle(.secondary)
                    Link("Open widget settings", destination: WidgetService.origin.appendingPathComponent("settings"))
                }
                if signedIn {
                    Section {
                        Button("Sign out", role: .destructive) {
                            do {
                                try SharedStore.clear()
                                snapshot = nil; signedIn = false; error = nil
                                WidgetCenter.shared.reloadAllTimelines()
                            } catch { self.error = "Could not sign out. Please try again." }
                        }.disabled(busy)
                    }
                }
            }
            .navigationTitle("Atriveo")
            .task { if signedIn { await load() } }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active && signedIn { Task { await load() } }
            }
            .onOpenURL { url in
                if url.scheme == "atriveo", url.host == "progress", signedIn { Task { await load() } }
            }
        }
    }
    @MainActor private func load(signingIn: Bool = false) async {
        guard !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            if signingIn { try await signIn.start(); signedIn = true }
            snapshot = try await WidgetService.refresh()
            WidgetCenter.shared.reloadAllTimelines()
        } catch WidgetService.ServiceError.signedOut {
            try? SharedStore.clear()
            signedIn = false; snapshot = nil
            error = "Please sign in to refresh your widgets."
            WidgetCenter.shared.reloadAllTimelines()
        } catch { self.error = error.localizedDescription }
    }
}
