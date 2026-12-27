import XCTest
@testable import BooksCore

final class WatchStateTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_000_000)

    private func playing(_ isPlaying: Bool = true, rate: Double = 1, at ms: Int64 = 60_000, after seconds: Double = 0) -> WatchState.Playing {
        .init(title: "Emma", chapter: "One", isPlaying: isPlaying, rate: rate, positionMs: ms,
              startMs: 0, endMs: 600_000, at: start.addingTimeInterval(seconds))
    }

    func testTheWatchCountsAlong() {
        XCTAssertEqual(playing(rate: 2).position(at: start.addingTimeInterval(10)), 80_000)
        XCTAssertEqual(playing(false).position(at: start.addingTimeInterval(10)), 60_000)
        XCTAssertEqual(playing().position(at: start.addingTimeInterval(9_999)), 600_000, "not past the chapter")
        XCTAssertEqual(playing().part(at: start), 0.1, accuracy: 0.001)
        XCTAssertEqual(playing(rate: 2).timeLeft(at: start), "4:30")
    }

    func testOnlyWhatTheWatchCannotKnowIsSent() {
        let state = WatchState(signedIn: true, playing: playing())
        XCTAssertFalse(state.differs(from: .init(signedIn: true, playing: playing(at: 90_000, after: 30))))
        XCTAssertTrue(state.differs(from: .init(signedIn: true, playing: playing(at: 120_000, after: 30))), "a skip")
        XCTAssertTrue(state.differs(from: .init(signedIn: true, playing: playing(false, at: 90_000, after: 30))), "a pause")
        XCTAssertTrue(state.differs(from: .init(signedIn: true)))
    }

    func testMessagesArriveAsTheyWereSent() {
        let state = WatchState(signedIn: true, playing: playing(), going: [.init(id: "a", title: "Emma", author: "Jane Austen", percent: 10)])
        XCTAssertEqual(WatchState(message: state.message), state)
        for command in [WatchCommand.look, .open("a"), .sleep(15), .sleep(nil), .sleepAtChapterEnd] {
            XCTAssertEqual(WatchCommand(message: command.message), command)
        }
        XCTAssertNil(WatchCommand(message: [:]))
    }
}
