import BooksCore
import SwiftUI

/// First launch: the server's address, then a sign-in (or, on a brand new
/// server, creating its administrator).
struct ConnectView: View {
    @Environment(AppModel.self) private var model

    @AppStorage("connect.address") private var address = ""
    @State private var server: (url: URL, info: ServerInfo)?
    @State private var username = ""
    @State private var password = ""
    @State private var displayName = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Field?

    private enum Field { case address, username, password }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 10) {
                        Image(systemName: "books.vertical.fill")
                            .font(.system(.largeTitle, design: .rounded).weight(.semibold))
                            .foregroundStyle(.tint)
                            .padding(18)
                            .glassEffect(.regular, in: .circle)
                            .accessibilityHidden(true)
                        Text(server == nil ? "Welcome to Earmark" : "Nearly there")
                            .font(.title2.weight(.semibold))
                        Text(server == nil
                             ? "Your own library of books and audiobooks, kept on your server and in step on every device."
                             : "Sign in once. This device then remembers you and keeps your place, even offline.")
                            .font(.subheadline).foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .accessibilityElement(children: .combine)
                }
                .listRowBackground(SwiftUI.Color.clear)
                if let server {
                    signInSection(server.url, server.info)
                } else {
                    addressSection
                }
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.circle")
                            .foregroundStyle(.red)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Earmark")
            .disabled(busy)
            .overlay { if busy { ProgressView() } }
        }
    }

    private var addressSection: some View {
        Section {
            TextField("books.example.com or 192.168.1.10:8080", text: $address)
                .textContentType(.URL)
                #if os(iOS)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()
                .focused($focus, equals: .address)
                .onSubmit(findServer)
            Button("Continue", action: findServer)
                .disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
        } header: {
            Text("Your server")
        } footer: {
            Text("The address of your Earmark server, as you would type it in a browser. On your home network that is usually the computer's name or number and a port, such as 192.168.1.10:8080.")
        }
        .onAppear { focus = .address }
    }

    @ViewBuilder
    private func signInSection(_ url: URL, _ info: ServerInfo) -> some View {
        Section {
            LabeledContent("Server", value: url.host ?? url.absoluteString)
            Button("Use a different server") {
                server = nil
                error = nil
            }
        }
        Section {
            TextField("User name", text: $username)
                .textContentType(.username)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()
                .focused($focus, equals: .username)
                .onSubmit { focus = .password }
            if info.needsSetup {
                TextField("Your name (optional)", text: $displayName)
                    .textContentType(.name)
            }
            SecureField(info.needsSetup ? "Password (8 characters or more)" : "Password", text: $password)
                .textContentType(info.needsSetup ? .newPassword : .password)
                .focused($focus, equals: .password)
                .onSubmit { submit(url, info) }
            Button(info.needsSetup ? "Create account" : "Sign in") { submit(url, info) }
                .disabled(username.isEmpty || password.count < (info.needsSetup ? 8 : 1))
        } header: {
            Text(info.needsSetup ? "Create the administrator" : "Sign in")
        } footer: {
            if info.needsSetup {
                Text("This server is new. The first account runs it and can add other people later.")
            }
        }
        .onAppear { focus = .username }
    }

    private func findServer() {
        run {
            let found = try await model.findServer(address)
            // A proxy in front of the server may already know who this is.
            if found.1.auth.trustedHeader, !found.1.needsSetup,
               (try? await model.signIn(server: found.0, username: nil, password: nil)) != nil {
                return
            }
            server = found
        }
    }

    private func submit(_ url: URL, _ info: ServerInfo) {
        run {
            if info.needsSetup {
                try await model.createAdministrator(server: url, username: username, password: password,
                                                    displayName: displayName.isEmpty ? nil : displayName)
            } else {
                try await model.signIn(server: url, username: username, password: password)
            }
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            do {
                try await work()
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}
