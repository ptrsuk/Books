# Giving Earmark an HTTPS address

On your home network `http://<address>:8080` works for nearly everything.
Three things in the web reader need an `https://` address, because browsers
only allow them there:

- opening the reader, and the books you downloaded, when the server cannot
  be reached (on a plane, on the train);
- installing it on a phone's home screen so that it opens like an app;
- keeping downloads in Safari for longer than a week without a visit, which
  needs the reader on the Home Screen.

The iPhone, iPad and Mac app does not need any of this for offline reading.
It is still worth doing if you use the app away from home, so that the
connection is encrypted.

Two ways follow. Use the first unless you already run a reverse proxy.
Where the steps say `8080`, use your server's port if you changed it.

## The easy way: Tailscale Serve

[Tailscale](https://tailscale.com) joins your own devices into a private
network and can give one of them an HTTPS address with a real certificate.
Nothing is opened to the internet, and there is no domain to buy. It is free
for personal use.

1. **Install Tailscale on the machine that runs Earmark** and sign in. On
   Unraid that is the Tailscale plugin from Community Applications; on
   other systems see [tailscale.com/download](https://tailscale.com/download).
2. **Install Tailscale on each phone, tablet and computer** you read on, and
   sign in to the same account.
3. **Turn on HTTPS for your Tailscale network**, once: in the
   [admin console](https://login.tailscale.com/admin/dns) open **DNS**, make
   sure **MagicDNS** is on, and under **HTTPS Certificates** choose
   **Enable HTTPS**.
4. **On the machine that runs Earmark**, in a terminal:

   ```sh
   tailscale serve --bg 8080
   ```

   It prints the new address, of the form
   `https://<machine>.<your-network>.ts.net`. The setting survives restarts.
   `tailscale serve status` shows it again; `tailscale serve reset` removes
   it.
5. **Open that address** on your phone, with Tailscale switched on there.
   The first visit can take a few seconds while the certificate is made.

Other ways to get the same result, if you would rather not use a terminal:

- **Unraid 7 or later**: edit the Earmark container, switch on **Use
  Tailscale** and choose **Serve**.
- **Docker Compose with nothing installed on the host**:
  [`deploy/docker-compose.tailscale.yml`](../deploy/docker-compose.tailscale.yml).

Good to know: the address only works on devices signed in to your Tailscale
network, at home or away. The machine's name (not its contents) appears in
public certificate records, as for every HTTPS certificate.

## With a reverse proxy: Caddy

Use this if you have a domain name pointed at your home and want Earmark
reachable without Tailscale. [Caddy](https://caddyserver.com) gets and
renews the certificate by itself.

1. Point a name such as `books.example.org` at your home's public address,
   and forward ports 80 and 443 on your router to the machine that runs
   Caddy.
2. Put this in Caddy's `Caddyfile` (use `localhost:8080` in place of
   `books:8080` when Caddy is not in the same Docker network as Earmark):

   ```
   books.example.org {
   	reverse_proxy books:8080
   }
   ```

3. Reload Caddy, then open `https://books.example.org`.
4. On the Earmark server set `TRUSTED_PROXIES` to Caddy's address, so that the
   limit on wrong passwords counts real visitors and not the proxy.

Earmark is then on the public internet, protected by its sign-in alone: use a
strong password and read [security.md](security.md). nginx, Nginx Proxy
Manager, Traefik and others work the same way; see
["A reverse proxy" in the install guide](install.md#a-reverse-proxy).

## After changing address

To a browser, the new address is a different site from the old one.

- **Sign in again** at the new address.
- **Download your books again** there. Those kept under the old address stay
  with the old address; remove them in its Settings to free the space.
- **Install the reader from the new address**: in Safari, Share, then Add to
  Home Screen; in Chrome or Edge, Settings in the reader, then Install.
- **In the iPhone, iPad and Mac app** nothing has to change. To use the new
  address there too, sign out and sign in with it.

Your place in each book, highlights and notes are on the server and are the
same whichever address you use.

## Checking it worked

Open the reader at the new address, then **Settings**. Under **Downloads**
the note that began "This address is plain HTTP" is gone, and on a phone
**Install** offers the home screen.
