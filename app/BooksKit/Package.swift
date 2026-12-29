// swift-tools-version: 6.0
import PackageDescription

// BooksCore: models, API client, local database, sync, downloads, audio engine.
//            No UI; builds and is tested on macOS as well as iOS.
// BooksUI:   every SwiftUI screen. The EPUB reader uses Readium, which is
//            iOS-only, so that part is compiled for iOS and iPadOS only.
let package = Package(
    name: "BooksKit",
    platforms: [.iOS("26.0"), .macOS("26.0"), .macCatalyst("26.0")],
    products: [
        .library(name: "BooksCore", targets: ["BooksCore"]),
        .library(name: "BooksUI", targets: ["BooksUI"]),
    ],
    dependencies: [
        .package(url: "https://github.com/groue/GRDB.swift.git", from: "7.12.0"),
        .package(url: "https://github.com/readium/swift-toolkit.git", from: "3.11.0"),
    ],
    targets: [
        .target(
            name: "BooksCore",
            dependencies: [.product(name: "GRDB", package: "GRDB.swift")]
        ),
        .target(
            name: "BooksUI",
            dependencies: [
                "BooksCore",
                .product(name: "ReadiumShared", package: "swift-toolkit", condition: .when(platforms: [.iOS, .macCatalyst])),
                .product(name: "ReadiumStreamer", package: "swift-toolkit", condition: .when(platforms: [.iOS, .macCatalyst])),
                .product(name: "ReadiumNavigator", package: "swift-toolkit", condition: .when(platforms: [.iOS, .macCatalyst])),
            ],
            resources: [.copy("Fonts"), .copy("Scripts"), .copy("Pictures")]
        ),
        .testTarget(
            name: "BooksCoreTests",
            dependencies: ["BooksCore"],
            resources: [.copy("sync-vectors.json")]
        ),
    ],
    swiftLanguageModes: [.v5]
)
