# Installing on Unraid, step by step

This is the long version of the Unraid section of [install.md](install.md),
written for the time while the repository and its Docker image are private:
it includes making the access token and signing Docker in. About fifteen
minutes. Once the project is public, steps 1 and 2 fall away and step 3 is a
single `wget`.

You need: the Unraid web interface open in a browser, your GitHub account
(one that can see this repository), and the path of the share that holds
your books.

## 1. Make an access token on GitHub

The image is private, so Unraid has to prove who it is when it downloads it.

1. On github.com: your picture (top right), **Settings**, then at the very
   bottom of the left column **Developer settings**, **Personal access
   tokens**, **Tokens (classic)**.
2. **Generate new token**, **Generate new token (classic)**.
3. **Note**: `Unraid Books`. **Expiration**: your choice; when it runs out,
   the running server carries on, and only updating needs a new token.
4. Tick two boxes:
   - **read:packages**, to download the image;
   - **repo**, to download the template file in step 3. Leave it unticked if
     you would rather copy that file by hand.
5. **Generate token** and copy the token (it starts `ghp_`). GitHub shows it
   once.

## 2. Sign Docker in on Unraid

Open the Unraid terminal (the `>_` button at the top right of the web
interface) and run this with your GitHub user name:

```sh
docker login ghcr.io -u YOUR_GITHUB_NAME
```

At `Password:` paste the token (nothing shows as you paste) and press Enter.
It should answer `Login Succeeded`. The warning about the password being
stored unencrypted is normal: it is kept in `/root/.docker/config.json` on
the Unraid server.

## 3. Put the template in place

In the same terminal, with the token in place of `TOKEN`:

```sh
curl -fL -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github.raw+json" \
  -o /boot/config/plugins/dockerMan/templates-user/my-books-server.xml \
  https://api.github.com/repos/ptrsuk/Books/contents/deploy/unraid/books-server.xml
```

No output means it worked; `ls -l /boot/config/plugins/dockerMan/templates-user/`
should list `my-books-server.xml` at about 5 KB. A `404` means the token was
made without **repo**, or belongs to an account that cannot see the
repository.

By hand instead: download
[`deploy/unraid/books-server.xml`](../deploy/unraid/books-server.xml) from
GitHub in your browser, open the Unraid **flash** share over the network,
and save it as `config/plugins/dockerMan/templates-user/my-books-server.xml`.

## 4. Add the container

1. Unraid web interface: **Docker**, **Add Container**.
2. **Template**: under **User templates** choose **books-server**. The form
   fills in.
3. Check these:

   | Field | What to enter |
   | --- | --- |
   | **Library** | The folder with your ebooks and audiobooks, for example `/mnt/user/media/books`. Read/write lets you add books from the apps; choose read-only if the server should never write there. If ebooks and audiobooks live in different shares, give their common parent (or see "more than one folder" below). |
   | **Appdata** | Leave `/mnt/user/appdata/books-server`, unless you have a cache pool: then enter `/mnt/cache/appdata/books-server` (with your pool's name in place of `cache`). The database lives here, and databases are slow and can be damaged behind the `/mnt/user` share layer; going to the pool directly avoids it. The server's log says so at start when it finds its database on such a share. |
   | **Port** | Leave 8080 unless something else on the server uses it. |
   | **Admin user**, **Admin password** | Optional. Fill both in to have your account made for you; the password needs at least 8 characters. Otherwise the first page you open asks you to make it. |

   Everything under **Show more settings** can stay as it is. Two you may
   want later are there: **OPDS catalogue** and **KOReader progress sync**,
   for e-readers.
4. **Apply**. Unraid downloads the image (about 150 MB) and starts the
   container. `denied` here means step 2 did not take: run it again.

More than one folder: after the container exists, edit it, **Add another
Path, Port, Variable, Label or Device**, type **Path**, container path
`/library/audiobooks` (any name under `/library`), host path the other
share, access mode read-only.

## 5. First run

1. On the **Docker** page click the container's icon, **WebUI**. Or open
   `http://<your Unraid address>:8080`.
2. Make the administrator (or sign in, if you filled in the admin fields).
   Do this straight away: until an administrator exists, anyone on your
   network who opens the page could become it.
3. The library is scanned by itself. `http://<address>:8080/admin/` shows
   progress and what was found. Books that look wrong: "Library layout" in
   [deployment.md](deployment.md#library-layout).
4. Add anyone else who will read, on the admin page under **Users**.

To check the server from a terminal: `curl http://localhost:8080/api/info`
answers with a line of JSON that starts `{"name":"books-server"`.

## 6. Your devices

- **Any browser on your network**: `http://<your Unraid address>:8080`.
- **Away from home, with Tailscale**: if the Unraid server is on your
  tailnet, the same thing works at `http://<its Tailscale name>:8080` from
  any of your Tailscale devices. For HTTPS, which browsers need before they
  will keep books for offline reading: on Unraid 7, edit the container, turn
  on **Use Tailscale** and choose **Serve**; otherwise see
  [install.md](install.md#tailscale), or the step-by-step
  [https.md](https.md).
- **The iPhone and iPad app**: enter the same address on its first screen
  and sign in.

## Reading and listening to the same book (optional)

For a book you have both as an EPUB and as an audiobook, the apps can
switch between the two at the same sentence once the pair has been lined
up. That is done by a second container, `books-aligner`, which is also
private, so step 2 must still hold.

1. Fetch its template, as in step 3:

   ```sh
   curl -fL -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github.raw+json" \
     -o /boot/config/plugins/dockerMan/templates-user/my-books-aligner.xml \
     https://api.github.com/repos/ptrsuk/Books/contents/deploy/unraid/books-aligner.xml
   ```

2. **Docker**, **Add Container**, **Template**: **books-aligner**. Fill in
   **Server address** (`http://<your Unraid address>:8080`, not
   `localhost`), and the **Administrator** name and **Password** you made
   in step 5. **Apply**.
3. Its log (container icon, **Logs**) shows the speech model downloading,
   about 200 MB, and then `speech model ready; waiting for books to line
   up`.
4. Put the EPUB and the audiobook in the library. They pair up by
   themselves when title and author agree; the simplest way to be sure is
   one folder holding both. On `http://<address>:8080/admin/`, under
   **Read and listen**, press **Line up every book that has an audiobook**.
   Progress shows there. Expect roughly a tenth of the audiobook's length
   on a desktop CPU, longer on a small NAS.
5. When it says done, open the book in the web reader: the reader has
   **Listen from here**, the player **Read from here**.

The container does nothing between jobs, so it can stay running, or be
stopped until the next pair. More: [alignment.md](alignment.md).

## Later

- **Updating.** **Docker** page, turn on **Advanced View** (top right), and
  use **force update** beside the container. Unraid's own "update available"
  check does not always see private images, so do not rely on it.
- **After restarting the Unraid server** the container starts as usual: the
  image is already on disk. Unraid keeps `/root` in memory, though, so the
  sign-in from step 2 can be forgotten. If an update answers `denied`,
  repeat step 2 and try again.
- **The token expired or was deleted**: make a new one and repeat step 2.
- **Backups**: the database is copied nightly into
  `/mnt/user/appdata/books-server/backups`. Including the appdata share in
  your usual backup is enough. More: [deployment.md](deployment.md#backups).
- **A book copied into the share does not show up.** Unraid does not
  always tell programs about new files under `/mnt/user`, so the server may
  not notice at once. It looks through the whole library every 24 hours
  regardless (**Scan interval (hours)**, under **Show more settings**), and you can
  start a scan any time from the web reader's **Settings** or from
  `/admin/`. Books added through the apps appear straight away.
- **Books added through the apps** are written as the user and group in the
  template (`99` and `100`, Unraid's `nobody` and `users`), with the same
  permissions as the library folder itself, so they can be read and tidied
  over the network like everything else in the share.
- **A book is in the share but not in the library**: the container's log
  (Docker page, container icon, **Logs**) names every file and folder the
  server was not allowed to open. Unraid's **Tools**, **New Permissions**
  on the share puts that right.
- **Forgot the password**: Docker page, container icon, **Console**, then
  `books-server reset-password YOUR_NAME`.

Trouble not covered here: the table at the end of
[install.md](install.md#if-something-is-wrong).
