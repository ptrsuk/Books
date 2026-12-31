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

    /// Held upright and lying down, after turning from the one to the other, and wherever the finger is.
    func testSwipingHoweverItIsHeld() {
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        launch("fingers")
        XCTAssertTrue(app.buttons["Library"].firstMatch.waitForExistence(timeout: 120))
        sleep(6)
        for (way, held) in [("lying down", UIDeviceOrientation.landscapeLeft), ("upright", .portrait)] {
            XCUIDevice.shared.orientation = held
            sleep(3)
            picture(way)
            // Across and well down: the same way over the glass is far steeper upright.
            drag(from: CGVector(dx: 0.78, dy: 0.35), to: CGVector(dx: 0.3, dy: held == .portrait && app.frame.width >= 700 ? 0.61 : 0.42))
            expect("Library", "\(way), across and down")
            drag(from: CGVector(dx: 0.25, dy: 0.4), to: CGVector(dx: 0.8, dy: 0.42))
            expect("Home", "\(way), and back")
            for height in [0.3, 0.55, 0.8] {
                let right = CGVector(dx: 0.8, dy: height), left = CGVector(dx: 0.25, dy: height + 0.03)
                for word in ["Library", "Notes", "Stats"] {
                    drag(from: right, to: left)
                    expect(word, "\(way), at \(height), on to \(word)")
                }
                for word in ["Notes", "Library", "Home"] {
                    drag(from: left, to: right)
                    expect(word, "\(way), at \(height), back to \(word)")
                }
            }
        }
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
        let after = String(describing: place.value ?? "")
        XCTAssertNotEqual(after, before, "swipes turn the page")
        // The book came out of its cover, and is not to be pulled back into it by a finger that turns pages.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
        XCTAssertTrue(menu.waitForNonExistence(timeout: 5))
        drag(from: CGVector(dx: 0.2, dy: 0.45), to: CGVector(dx: 0.85, dy: 0.46))
        sleep(2)
        drag(from: CGVector(dx: 0.5, dy: 0.2), to: CGVector(dx: 0.51, dy: 0.85))
        sleep(2)
        drag(from: CGVector(dx: 0.005, dy: 0.45), to: CGVector(dx: 0.8, dy: 0.46))
        sleep(2)
        picture("book, after going back and down")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "the book is still open")
        XCTAssertNotEqual(String(describing: place.value ?? ""), after, "a swipe the other way turns back")
    }

    /// A book opens out of its cover, and goes back into it.
    func testABookOpensOutOfItsCover() {
        launch("fingers")
        let library = app.buttons["Library"].firstMatch
        XCTAssertTrue(library.waitForExistence(timeout: 120))
        sleep(6)
        library.tap()
        expect("Library", "a tap on a word goes there")
        sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.16, dy: 0.42)).tap()
        let page = app.buttons["Collections"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 8), "a tap on a cover opens its page")
        sleep(1)
        picture("page of a book")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(page.waitForNonExistence(timeout: 8), "and back")
        sleep(1)
        picture("library again")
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
