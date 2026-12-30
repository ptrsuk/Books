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
        expect("Library", "a swipe goes from Home to Library")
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
        let menu = app.buttons["Appearance"].firstMatch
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

    // MARK: Only down

    private var menu: XCUIElement { app.buttons["Appearance"].firstMatch }

    private func openBook(_ mode: String) {
        launch(mode)
        XCTAssertTrue(menu.waitForExistence(timeout: 240))
        sleep(12)
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
    }

    /// The page the reader says it is on, with the menu brought up to ask it.
    private func place() -> String {
        if !menu.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
            XCTAssertTrue(menu.waitForExistence(timeout: 5))
        }
        let slider = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Place in the book'")).firstMatch
        return String(describing: slider.value ?? "")
    }

    private func onlyDown(_ mode: String) {
        openBook(mode)
        let before = place()
        for (from, to) in [(0.85, 0.15), (0.15, 0.85)] {
            drag(from: CGVector(dx: from, dy: 0.45), to: CGVector(dx: to, dy: 0.46))
            sleep(2)
            XCTAssertEqual(place(), before, "\(mode): a finger going sideways moves nothing")
        }
        picture("\(mode), after going sideways")
        for _ in 0..<5 {
            drag(from: CGVector(dx: 0.5, dy: 0.7), to: CGVector(dx: 0.51, dy: 0.25))
            sleep(2)
        }
        XCTAssertNotEqual(place(), before, "\(mode): a finger going up goes on in the book")
        picture("\(mode), after going down")
    }

    func testPagesThatGoDownDoNotGoSideways() { onlyDown("fingers-down") }
    func testAStripGoesOnlyDownAndOnIntoTheNextChapter() { onlyDown("fingers-scroll") }

    /// A PDF has the same menu as any other book.
    func testThePDFHasTheSameMenu() {
        openBook("fingers-pdf")
        for name in ["Search in this book", "Bookmark this page", "Contents, bookmarks and highlights", "Draw on the page"] {
            XCTAssertTrue(app.buttons[name].firstMatch.exists, name)
        }
        picture("pdf menu")
        menu.tap()
        XCTAssertTrue(app.switches["Two pages side by side"].firstMatch.waitForExistence(timeout: 8) || app.staticTexts["Turning pages"].firstMatch.exists)
        sleep(1)
        picture("pdf appearance")
    }
}
