# Installing Earmark

From nothing to reading on your devices. Pick the section for your machine,
then carry on at [First run](#first-run).

- [Docker Compose](#docker-compose): any Linux box, NAS, Mac or Windows PC with Docker
- [Unraid](#unraid)
- [Reaching it from outside your home](#reaching-it-from-outside-your-home): Tailscale, or a reverse proxy with HTTPS
- [Updating](#updating)
- [If something is wrong](#if-something-is-wrong)

What you need: a machine that can run Docker, a folder of ebooks and
audiobooks, and about 200 MB of disk for the image. The server uses roughly
150 MB of memory with a library of 25,000 titles.

> **While the repository is private**, so are its images, and `docker pull`
> answers "denied". Either sign Docker in once on the machine that will run
> the server, with a GitHub personal access token (classic) that has the
> `read:packages` scope:
>
> ```sh
> docker login ghcr.io -u YOUR_GITHUB_NAME
> ```
>
> or build the image yourself: clone the repository and use the `build:`
> lines that are commented out in `docker-compose.yml`. Once the project is
> public none of this is needed.

## Docker Compose

1. Copy [`docker-compose.yml`](../docker-compose.yml) to the machine.
2. Change the two paths under `volumes`:
   - the left side of `/library` to the folder that holds your books
     (add `:ro` after `/library` if the server should never write there;
     adding books from the apps then stops working);
   - the left side of `/config` to an empty folder for the server's own data.
3. Set `PUID` and `PGID` to the user that should own the files in that data
   folder (`id -u` and `id -g` show yours).
4. Start it:

   ```sh
   docker compose up -d
   docker compose logs -f books     # watch the first scan; Ctrl-C to stop watching
   ```

The server is now at `http://<the machine's address>:8080`.

More than one library folder: mount each one somewhere under `/library`
(`- /mnt/audiobooks:/library/audiobooks:ro`), or mount them separately and
list them in `LIBRARY_DIRS` (`/books,/audiobooks`).

## Unraid

In a hurry: [First evening](tonight.md) is the whole path in ten steps.
While the repository is private, follow
[Installing on Unraid, step by step](install-unraid.md) instead: it covers
the access token and signing Docker in. The short version, for when the
project is public:

1. Open a terminal on the Unraid server (the `>_` button) and fetch the
   template:

   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-books-server.xml \
     https://raw.githubusercontent.com/ptrsuk/Books/main/deploy/unraid/books-server.xml
   ```

   While the repository is private that address needs a sign-in; copy
   [`deploy/unraid/books-server.xml`](../deploy/unraid/books-server.xml) to
   that folder on the flash drive by hand instead (it is
   `config/plugins/dockerMan/templates-user/` when the flash share is opened
   over the network), and run the `docker login` from the note above in the
   same terminal.
2. In the Unraid web interface: **Docker**, **Add Container**, and choose
   **books-server** from the **Template** list.
3. Check the two paths:
   - **Library**: the share with your books, for example
     `/mnt/user/media/books`. Read/write lets you add books from the apps;
     pick read-only if the server should never write there.
   - **Appdata**: leave it at `/mnt/user/appdata/books-server`.
4. Optionally fill in **Admin user** and **Admin password** to create your
   account straight away. **Apply**.

The container's icon menu has **WebUI**, which opens the reader. The address
is `http://<your Unraid address>:8080`.

## First run

1. Open `http://<address>:8080` in a browser. A new server asks you to create
   the administrator: choose a user name and a password of at least 8
   characters. (If you set `ADMIN_USER` and `ADMIN_PASSWORD`, sign in with
   those instead.) Do this straight away: until an administrator exists,
   anyone who can reach the server can become it.
2. The first scan starts by itself. It reads every book once, at very roughly
   200 titles a second for small files on fast disks and slower for big
   audiobooks on hard disks. `http://<address>:8080/admin/` shows how far it
   has got and what it found.
3. Books missing or filed oddly? See "Library layout" in
   [deployment.md](deployment.md#library-layout). `Author/Title/files` works
   best, and the files' own tags win over folder names.
4. Add the people who will read: on the admin page, under **Users**. Each
   person has their own positions, highlights and notes; everyone sees the
   whole library.
5. On each device, open the same address in a browser, or enter it in the
   Earmark app, and sign in.

### Nothing to read yet?

A script in the repository fetches a few public-domain books (three EPUBs, a
PDF and a short audiobook that is already lined up with its ebook), so every
part of the reader can be tried straight away:

```sh
git clone https://github.com/ptrsuk/Books.git
python3 Books/tools/demo-library/make.py --out /path/to/your/library/Sample \
    --server http://<address>:8080 --user <your administrator name>
```

It needs Python 3.11 or newer and nothing else. What is in it:
[tools/demo-library](../tools/demo-library/README.md).

## Reaching it from outside your home

On your home network plain `http://` is fine. Away from home you want the
connection encrypted, and for the web reader to work offline a browser
insists on HTTPS as well. Three ways, easiest first. If all you want is an
`https://` address for the web reader, [https.md](https.md) has the same
two routes as numbered steps, and what to do afterwards.

### Tailscale

[Tailscale](https://tailscale.com) joins your devices into a private network.
Nothing is opened to the internet.

- **The machine already runs Tailscale** (the Unraid plugin, for example).
  The server is reachable from your other Tailscale devices at
  `http://<machine name>:8080` with no further set-up. For HTTPS with a real
  certificate, turn on HTTPS certificates on the DNS page of the Tailscale
  admin console, then run on the machine:

  ```sh
  tailscale serve --bg 8080
  ```

  It prints the address, of the form `https://<machine>.<tailnet>.ts.net`.
- **Unraid 7 or later** can also give the container its own Tailscale
  address: edit the container, switch on **Use Tailscale**, and choose
  **Serve** for the web interface.
- **As a pair of containers**, with nothing installed on the host: use
  [`deploy/docker-compose.tailscale.yml`](../deploy/docker-compose.tailscale.yml);
  the steps are at the top of that file. It also shows how to let your
  Tailscale identity stand in for the password.

### A reverse proxy

If you already publish services from home, put Earmark behind the same proxy.

- **Caddy** gets and renews the certificate by itself:
  [`deploy/Caddyfile.example`](../deploy/Caddyfile.example).
- **nginx**: [`deploy/nginx.conf.example`](../deploy/nginx.conf.example).
- **Nginx Proxy Manager, Traefik, SWAG and others** need nothing special:
  forward to port 8080, allow WebSockets, and do not limit the request size.

Then, on the server:

- set `TRUSTED_PROXIES` to the proxy's address, so that the limit on wrong
  passwords counts real visitors and not the proxy;
- set `BASE_URL` if Earmark lives on a sub-path (`https://example.org/books`)
  or if you use single sign-on.

A server on the public internet is protected by its sign-in alone. Use a
strong password, and read [security.md](security.md) for what that covers.

### Single sign-on

If you run Authentik, Keycloak, Authelia or similar, people can sign in
through it: see "single sign-on" in
[deployment.md](deployment.md#accounts-and-sign-in).

## Updating

```sh
docker compose pull
docker compose up -d
```

On Unraid: **Docker**, **Check for Updates**, then **apply update** beside
the container (for a private image, **Advanced View** and **force update**). The database is upgraded by itself on start. A copy from each
of the last seven days is in the data folder under `backups`, should you
want to go back: see "Backups" in [deployment.md](deployment.md#backups).

Image tags: `edge` follows the newest code. Once releases are tagged,
`1.2` and `1.2.3`-style tags stay put, and `latest` is the newest
release.

## If something is wrong

| What you see | Likely cause |
| --- | --- |
| `denied` or `unauthorized` when pulling the image | The repository is private: see the note at the top. |
| The page does not load | Check `docker compose ps` and `docker compose logs books`. Another program may already use port 8080: change the left side of `"8080:8080"`. |
| The container shows as **unhealthy** (`docker ps`, or the Docker page on Unraid) | The server is running but cannot do its work. `docker inspect --format '{{json .State.Health.Log}}' books` (or open `http://<address>:8080/api/ready`) names the check: `library` missing, unreadable or empty means the books folder is not mounted where the container expects it; `data` not writable means `/config` is read-only, full, or owned by someone else. |
| The library is empty | The left side of the `/library` volume is wrong, or the container's user cannot read it. `docker compose exec books ls /library` shows what the server sees. |
| `permission denied` on `/config` in the log | Set `PUID` and `PGID` to the owner of the data folder (99 and 100 on Unraid). |
| New files do not appear | Network shares often do not report changes. Press **Scan now** on the admin page; a full scan also runs every 24 hours (`SCAN_INTERVAL_HOURS`). |
| An ebook and its audiobook show as two titles | Their titles or authors differ by more than the server will bridge on its own ("Library layout" in [deployment.md](deployment.md#library-layout) says what it bridges). Put the two in a folder of their own (`Author/Title/`), fix the tags, or attach one to the other: "Correcting metadata" in [api.md](api.md). |
| Audio stops or will not seek behind a proxy | The proxy is buffering or stripping `Range` headers; see the nginx example. |
| Forgot a password | Another administrator can delete and re-add the account, but that loses its reading history. Better: `docker compose exec books books-server reset-password NAME`, which asks for a new password and signs that person's devices out. It works for the administrator too. |

Every setting is listed in [deployment.md](deployment.md#settings).
