import SwiftUI
import WidgetKit

struct ProgressEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
    var signedOut = false
    var offline = false
}
struct ProgressProvider: TimelineProvider {
    func placeholder(in context: Context) -> ProgressEntry { .init(date: Date(), snapshot: .sample) }
    func getSnapshot(in context: Context, completion: @escaping (ProgressEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : .init(date: Date(), snapshot: SharedStore.snapshot(), signedOut: SharedStore.token() == nil))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<ProgressEntry>) -> Void) {
        Task {
            var snapshot = SharedStore.snapshot()
            var signedOut = SharedStore.token() == nil
            var offline = false
            if !signedOut {
                do { snapshot = try await WidgetService.refresh() }
                catch WidgetService.ServiceError.signedOut { signedOut = true; snapshot = nil }
                catch { offline = true }
            }
            let now = Date()
            let entry = ProgressEntry(date: now, snapshot: signedOut ? nil : snapshot, signedOut: signedOut, offline: offline)
            // Requests are budgeted by iOS. Never promise an exact refresh interval.
            var entries = [entry]
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = WidgetProgress.timeZone
            if let midnight = calendar.nextDate(after: now, matching: DateComponents(hour: 0), matchingPolicy: .nextTime) {
                // Ensure yesterday's cached count is explicitly marked as stale after midnight.
                entries.append(.init(date: midnight, snapshot: entry.snapshot, signedOut: signedOut, offline: offline))
            }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(15 * 60))))
        }
    }
}
struct ProgressWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ProgressEntry
    var body: some View {
        Group {
            if let snapshot = entry.snapshot {
                VStack(spacing: 2) {
                    ProgressCard(snapshot: snapshot, compact: family == .systemSmall)
                    if entry.offline && !snapshot.isPreviousDay(at: entry.date) {
                        Text("Last update \(snapshot.fetchedAt.formatted(date: .omitted, time: .shortened))")
                            .font(.system(size: 9)).foregroundStyle(.secondary)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Label("Atriveo", systemImage: "chart.bar.fill").font(.headline)
                    Text(entry.signedOut ? "Sign in to see your progress" : "Open Atriveo to load your progress")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .containerBackground(.background, for: .widget)
        .widgetURL(URL(string: "atriveo://progress"))
    }
}
@main
struct AtriveoWidgets: Widget {
    let kind = "AtriveoProgress"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ProgressProvider()) { entry in ProgressWidgetView(entry: entry) }
            .configurationDisplayName("Application progress")
            .description("Your daily goal, streak, application history and employer replies.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}
