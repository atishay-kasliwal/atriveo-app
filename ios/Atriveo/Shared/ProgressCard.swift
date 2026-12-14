#if canImport(SwiftUI)
import SwiftUI

struct ProgressCard: View {
    let snapshot: WidgetSnapshot
    var compact = false
    private var data: WidgetProgress { snapshot.progress }
    private var prefs: WidgetPreferences { snapshot.preferences.widget }
    private var goal: Int { max(1, snapshot.preferences.goal) }
    private var accent: Color {
        switch prefs.accent {
        case "green": return Color(red: 0.16, green: 0.62, blue: 0.43)
        case "amber": return Color(red: 0.90, green: 0.58, blue: 0.10)
        case "rose": return Color(red: 0.85, green: 0.24, blue: 0.36)
        default: return Color(red: 0.14, green: 0.33, blue: 0.91)
        }
    }
    private var ring: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.09), lineWidth: compact ? 10 : 12)
            Circle().trim(from: 0, to: min(1, CGFloat(data.appliedToday) / CGFloat(goal)))
                .stroke(accent, style: StrokeStyle(lineWidth: compact ? 10 : 12, lineCap: .round))
                .rotationEffect(.degrees(-90))
            VStack(spacing: 0) {
                Text(data.appliedToday, format: .number).font(.system(size: compact ? 30 : 36, weight: .bold, design: .rounded)).minimumScaleFactor(0.6)
                Text(data.appliedToday >= goal ? "Goal reached" : "of \(goal)").font(.system(size: 11)).foregroundStyle(.secondary)
            }.padding(10)
        }.frame(width: compact ? 82 : 100, height: compact ? 82 : 100)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(data.appliedToday) of \(goal) applications")
    }
    private var brand: some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 3).fill(Color.blue).frame(width: 10, height: 10)
            Text("Atriveo").font(.system(size: 12, weight: .semibold))
        }
    }
    private var status: String {
        if snapshot.isPreviousDay(at: Date()) { return "Previous day · Open to refresh" }
        let streak = data.streak(goal: goal)
        if prefs.streak && streak > 0 { return "\(streak)-day streak" }
        return data.appliedToday >= goal ? "Goal reached" : "\(goal - data.appliedToday) to go"
    }
    var body: some View {
        Group {
            if compact {
                VStack(spacing: 8) {
                    brand
                    ring
                    Text(status).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                HStack(spacing: 16) {
                    VStack(spacing: 8) {
                        ring
                        Text(status).font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(2)
                    }
                    VStack(alignment: .leading, spacing: 7) {
                        brand
                        if prefs.streak { Text("\(data.streak(goal: goal))-day streak").font(.system(size: 12, weight: .medium)) }
                        if prefs.trend {
                            HStack(alignment: .bottom, spacing: 3) {
                                ForEach(Array(data.days.suffix(14).enumerated()), id: \.offset) { _, day in
                                    let value = day.day == data.dayKey ? data.appliedToday : day.applied
                                    RoundedRectangle(cornerRadius: 1)
                                        .fill(accent.opacity(value >= goal ? 1 : 0.3))
                                        .frame(maxWidth: .infinity)
                                        .frame(height: max(2, 28 * CGFloat(value) / CGFloat(max(goal, data.days.map(\.applied).max() ?? 1, data.appliedToday))))
                                }
                            }.frame(height: 28)
                                .accessibilityLabel("Application history for the last \(min(14, data.days.count)) days")
                        }
                        HStack(spacing: 10) {
                            if prefs.responses { counter(data.responseEmailsToday, "replies") }
                            if prefs.interviews { counter(data.interviewEmailsToday, "interviews") }
                            if prefs.review { counter(data.reviewCount, "to review") }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }
    private func counter(_ count: Int, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(count, format: .number).font(.system(size: 13, weight: .semibold))
            Text(label).font(.system(size: 9)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }.accessibilityElement(children: .combine)
    }
}
#endif
