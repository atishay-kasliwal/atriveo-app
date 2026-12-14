import Foundation

struct WidgetPreferences: Codable {
    var responses = true
    var interviews = true
    var review = true
    var streak = true
    var trend = true
    var accent = "blue"
}
struct ProgressPreferences: Codable {
    var goal: Int
    var widget: WidgetPreferences
}
struct DayCount: Codable {
    var day: String
    var applied: Int
}
struct WidgetProgress: Codable {
    var dayKey: String
    var appliedToday: Int
    var interviewEmailsToday: Int
    var responseEmailsToday: Int
    var reviewCount: Int
    var days: [DayCount]

    static let timeZone = TimeZone(identifier: "America/New_York")!
    static func dayKey(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
    // Missing calendar days break a streak, even if the API returns sparse history.
    func streak(goal: Int) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Self.timeZone
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = Self.timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        guard var cursor = formatter.date(from: dayKey) else { return 0 }
        let byDay = Dictionary(days.map { ($0.day, $0.applied) }, uniquingKeysWith: { _, last in last })
        var result = 0
        if appliedToday >= max(1, goal) { result += 1 }
        while let previous = calendar.date(byAdding: .day, value: -1, to: cursor) {
            guard let count = byDay[formatter.string(from: previous)], count >= max(1, goal) else { break }
            result += 1
            cursor = previous
        }
        return result
    }
}
struct WidgetSnapshot: Codable {
    var progress: WidgetProgress
    var preferences: ProgressPreferences
    var fetchedAt: Date
    func isPreviousDay(at date: Date) -> Bool { progress.dayKey != WidgetProgress.dayKey(for: date) }
    static var sample: Self {
        let day = WidgetProgress.dayKey(for: Date())
        return Self(progress: .init(dayKey: day, appliedToday: 7, interviewEmailsToday: 1, responseEmailsToday: 2, reviewCount: 3,
            days: [.init(day: day, applied: 7)]), preferences: .init(goal: 15, widget: .init()), fetchedAt: Date())
    }
}
