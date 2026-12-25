// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "GitNapMac",
    platforms: [
        .macOS(.v13),
    ],
    dependencies: [
        .package(path: "../../macwebshell"),
    ],
    targets: [
        .executableTarget(
            name: "GitNap",
            dependencies: [
                .product(name: "MacWebShell", package: "macwebshell"),
            ]
        ),
    ]
)
