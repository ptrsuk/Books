import XCTest

/// Real touches on the app in a simulator (scripts/fingers.sh). The app signs
/// itself in as for its own test, and then waits.
final class FingerTests: XCTestCase {
    private let app = XCUIApplication()

    private func launch(_ mode: String) {
        continueAfterFailure = false
        for (key, value) in ProcessInfo.processInfo.environment where key.hasPrefix("BOOKS_SELFTEST_") { app.launchEnvironment[key] = value }
        app.launchEnvironment["BOOKS_SELFTEST_MODE"] = mode
        app.launch()
    }

    private func drag(from: CGVector, to: CGVector) {
        app.coordinate(withNormalizedOffset: from).press(forDuration: 0.03, thenDragTo: app.coordinate(withNormalizedOffset: to), withVelocity: .fast, thenHoldForDuration: 0)
    }

    private func picture(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func expect(_ word: String, _ message: String) {
        let here = app.buttons.matching(NSPredicate(format: "label == %@ AND selected == true", word)).firstMatch
        let found = here.waitForExistence(timeout: 6)
        picture(word)
        XCTAssertTrue(found, message)
    }

    func testSwipingBetweenTheScreens() {
        launch("fingers")
        XCTAssertTrue(app.buttons["Library"].firstMatch.waitForExistence(timeout: 120))
        sleep(6)
        let right = CGVector(dx: 0.8, dy: 0.4), left = CGVector(dx: 0.2, dy: 0.42)
        drag(from: right, to: left)
        expect("Library", "a swipe goes from Now to Library")
        drag(from: CGVector(dx: 0.5, dy: 0.7), to: CGVector(dx: 0.52, dy: 0.4))
        expect("Library", "going down the list stays in Library")
        drag(from: right, to: left)
        expect("Notes", "a swipe goes from Library to Notes")
        drag(from: right, to: left)
        expect("Stats", "a swipe goes from Notes to Stats")
        drag(from: right, to: left)
        expect("Stats", "nothing is after Stats")
        drag(from: left, to: right)
        expect("Notes", "a swipe the other way goes back")
        XCTAssertFalse(app.buttons["Close book"].exists, "no book was opened by a swipe")
    }

    func testTapsAndSwipesOnAPage() {
        launch("fingers-read")
        // "Close book" is also the name of an unseen button for the keyboard, there with or without the menu.
        let menu = app.buttons["Text settings"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 240))
        sleep(12)
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        let place = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Place in the book'")).firstMatch
        XCTAssertTrue(place.waitForExistence(timeout: 20))
        let before = String(describing: place.value ?? "")
        picture("book")
        for across in [0.06, 0.94, 0.06, 0.5] {
            let shown = menu.exists
            app.coordinate(withNormalizedOffset: CGVector(dx: across, dy: 0.45)).tap()
            XCTAssertTrue(shown ? menu.waitForNonExistence(timeout: 5) : menu.waitForExistence(timeout: 5), "a tap at \(across) is for the menu")
            sleep(1)
            if menu.exists { XCTAssertEqual(String(describing: place.value ?? ""), before, "a tap at \(across) does not turn the page") }
        }
        // And the page still turns with a swipe.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
        XCTAssertTrue(menu.waitForNonExistence(timeout: 5))
        for _ in 0..<3 {
            drag(from: CGVector(dx: 0.8, dy: 0.45), to: CGVector(dx: 0.15, dy: 0.46))
            sleep(2)
        }
        XCTAssertFalse(menu.exists, "a swipe does not bring up the menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.45)).tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        picture("book, three pages on")
        XCTAssertNotEqual(String(describing: place.value ?? ""), before, "swipes turn the page")
    }
}
