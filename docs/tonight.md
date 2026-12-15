# First evening: from nothing to reading

Ten steps for a first install on Unraid while the image is private, then the
browser and the app. About twenty minutes. Every step links to the longer
explanation in case it does not go as written.

You need: the Unraid web interface, your GitHub account, the path of the
share that holds your books, and for step 9 a Mac with Xcode and this
repository cloned.

1. **Make a token.** github.com, your picture, **Settings**, **Developer
   settings**, **Personal access tokens**, **Tokens (classic)**, **Generate
   new token (classic)**. Tick **read:packages** and **repo**. Copy the
   token (`ghp_...`). ([more](install-unraid.md#1-make-an-access-token-on-github))

2. **Sign Docker in.** In the Unraid terminal (`>_`, top right), with your
   GitHub name, pasting the token at `Password:`. It answers
   `Login Succeeded`.

   ```sh
   docker login ghcr.io -u YOUR_GITHUB_NAME
   ```

3. **Fetch the template.** Same terminal, with the token in place of `TOKEN`.
   No output means it worked.

   ```sh
   curl -fL -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github.raw+json" \
     -o /boot/config/plugins/dockerMan/templates-user/my-books-server.xml \
     https://api.github.com/repos/ptrsuk/Books/contents/deploy/unraid/books-server.xml
   ```

4. **Add the container.** **Docker**, **Add Container**, **Template**:
   **books-server** (under User templates). Set **Library** to your books
   share, for example `/mnt/user/media/books`; leave **Appdata** and
   **Port**. **Apply** and wait for the download (about 150 MB).
   `denied` means step 2 did not take.
   ([more](install-unraid.md#4-add-the-container))

5. **Make your account.** Open `http://<Unraid address>:8080`. It asks for
   a user name and a password of at least 8 characters: that is the
   administrator. Do it straight away.

6. **Watch the first scan.** `http://<Unraid address>:8080/admin/` shows
   what was found, and lists any files that cannot be opened. Roughly 200
   titles a second for small files; big audiobooks on hard disks are
   slower. Nothing to read yet? The
   [sample library](install.md#nothing-to-read-yet) adds five titles.

7. **Read in the browser.** Back at `http://<Unraid address>:8080`: open a
   book, turn a few pages, play an audiobook. On another device on the same
   network, open the same address and sign in: it carries on where you
   stopped.

8. **From outside the house (optional).** With Tailscale on the Unraid
   server the same address works at `http://<its Tailscale name>:8080` from
   your other Tailscale devices. HTTPS, which browsers want before they keep
   books offline: [install.md](install.md#tailscale).

9. **The app, on the Mac first.** In the cloned repository:

   ```sh
   cd app
   cp Config/Signing.xcconfig.template Config/Signing.xcconfig   # then edit it
   xcodegen generate && open Books.xcodeproj
   ```

   Choose **My Mac (Designed for iPad)** or an iPhone simulator and run. On
   its first screen enter `http://<Unraid address>:8080` (or the Tailscale
   name) and sign in with the account from step 5.
   ([more](../app/README.md#build-and-run))

10. **Check that the two agree.** Read a few pages in the app, then open
    the same book in the browser: it should offer the place you reached.
    The admin page lists both under **Devices**.

Later the same evening, for a book you have as both EPUB and audiobook:
add the `books-aligner` container and press one button on the admin page
([five short steps](install-unraid.md#reading-and-listening-to-the-same-book-optional)).

If a step fails: the table at the end of
[install.md](install.md#if-something-is-wrong), and "Later" in
[install-unraid.md](install-unraid.md#later) for updating, restarts and a
forgotten password.

Not yet tried on a real Unraid server: steps 1 to 4 were checked piece by
piece (the template downloads through that address, and a container given
the template's settings starts and serves), but the first real pull of the
private image is yours.
