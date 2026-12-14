import Foundation

@main
struct WidgetModelsTests {
    static func main() throws {
        let tests = Self()
        try tests.testDecodesExistingServerPayloadAndPreferences()
        tests.testUnmetTodayPreservesYesterdaysStreak()
        tests.testMetTodayExtendsStreakAndMissingDaysBreakIt()
        tests.testStreakUsesCurrentCountAndCalendarOrder()
        try tests.testNewYorkDayBoundaryAndStaleSnapshot()
        print("Passed 5 widget model checks")
    }
    func progress(today: Int, days: [DayCount]) -> WidgetProgress {
        .init(dayKey: "2026-12-14", appliedToday: today, interviewEmailsToday: 1, responseEmailsToday: 2, reviewCount: 3, days: days)
    }
    func testDecodesExistingServerPayloadAndPreferences() throws {
        let payload = Data(#"{"version":1,"dayKey":"2026-12-14","timeZone":"America/New_York","generatedAt":"2026-12-14T16:00:00.000Z","appliedToday":7,"interviewEmailsToday":1,"assessmentEmailsToday":0,"responseEmailsToday":2,"reviewCount":3,"days":[{"day":"2026-12-14","applied":7}]}"#.utf8)
        let decoded = try JSONDecoder().decode(WidgetProgress.self, from: payload)
        expectEqual(decoded.appliedToday, 7)
        let prefs = try JSONDecoder().decode(ProgressPreferences.self, from: Data(#"{"goal":15,"widget":{"responses":true,"interviews":false,"review":true,"streak":true,"trend":true,"accent":"rose"},"place":{},"timeZone":"America/New_York"}"#.utf8))
        expectEqual(prefs.widget.accent, "rose")
        expectFalse(prefs.widget.interviews)
    }
    func testUnmetTodayPreservesYesterdaysStreak() {
        let p = progress(today: 7, days: [.init(day: "2026-12-12", applied: 16), .init(day: "2026-12-13", applied: 15), .init(day: "2026-12-14", applied: 7)])
        expectEqual(p.streak(goal: 15), 2)
    }
    func testMetTodayExtendsStreakAndMissingDaysBreakIt() {
        let p = progress(today: 18, days: [.init(day: "2026-12-11", applied: 20), .init(day: "2026-12-13", applied: 15), .init(day: "2026-12-14", applied: 18)])
        expectEqual(p.streak(goal: 15), 2)
    }
    func testStreakUsesCurrentCountAndCalendarOrder() {
        let p = progress(today: 18, days: [.init(day: "2026-12-13", applied: 15), .init(day: "2026-12-14", applied: 0), .init(day: "2026-12-12", applied: 2)])
        expectEqual(p.streak(goal: 15), 2)
    }
    func testNewYorkDayBoundaryAndStaleSnapshot() throws {
        let date = try unwrap(ISO8601DateFormatter().date(from: "2026-12-15T04:59:00Z"))
        let nextDay = date.addingTimeInterval(60)
        expectEqual(WidgetProgress.dayKey(for: date), "2026-12-14")
        expectEqual(WidgetProgress.dayKey(for: nextDay), "2026-12-15")
        let snapshot = WidgetSnapshot(progress: progress(today: 7, days: []), preferences: .init(goal: 15, widget: .init()), fetchedAt: date)
        expectFalse(snapshot.isPreviousDay(at: date))
        expectTrue(snapshot.isPreviousDay(at: nextDay))
        let restored = try JSONDecoder().decode(WidgetSnapshot.self, from: JSONEncoder().encode(snapshot))
        expectEqual(restored.progress.appliedToday, 7)
    }
}

private func expectEqual<T: Equatable>(_ actual: T, _ expected: T, file: StaticString = #file, line: UInt = #line) {
    precondition(actual == expected, "Expected \(expected), got \(actual)", file: file, line: line)
}
private func expectTrue(_ value: Bool, file: StaticString = #file, line: UInt = #line) {
    precondition(value, "Expected true", file: file, line: line)
}
private func expectFalse(_ value: Bool, file: StaticString = #file, line: UInt = #line) {
    precondition(!value, "Expected false", file: file, line: line)
}
private func unwrap<T>(_ value: T?) throws -> T {
    guard let value else { throw NSError(domain: "WidgetModelChecks", code: 1) }
    return value
}
