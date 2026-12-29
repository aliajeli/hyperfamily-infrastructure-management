# Apache Guacamole integration

HyperFamily uses Apache Guacamole for **in-app RDP** to Checkout, Client and Server devices. The Guacamole server is a separate Linux service. HyperFamily does not bundle it into the Windows service installer and does not require Docker.

## Architecture

1. HyperFamily reads the device IPv4 address and the effective credential (device override first, equipment-type default second).
2. The backend decrypts the saved Windows credential and builds a single-connection JSON Authentication payload.
3. The payload is signed with HMAC-SHA-256, encrypted using AES-128-CBC, and submitted to Guacamole's `/api/tokens` endpoint.
4. The browser receives only the short-lived Guacamole auth token and connection identifier. It loads the official `guacamole-common-js` asset through HyperFamily and connects to the Guacamole WebSocket tunnel. The Windows password is not returned to the browser.

The JSON Authentication extension requires a 128-bit (32 hexadecimal character) shared secret and accepts a millisecond Unix expiry timestamp. The HyperFamily backend generates a two-minute JSON authentication envelope for each RDP connection.

## Native Linux installation (no Docker)

Use the same Guacamole version for the web application, server daemon and authentication extension. The currently documented integration targets Apache Guacamole **1.6.0**. Check the official [release page](https://guacamole.apache.org/releases/) before deploying an upgrade and keep all three components on the same release.

Install a servlet container (for example Apache Tomcat), Java, a C compiler and the native dependencies required by `guacamole-server`. Build and install `guacamole-server` from the official source archive with the RDP/FreeRDP support enabled, then run `guacd` as a system service. Download the matching `guacamole.war` and deploy it to the servlet container's webapps directory as `guacamole.war`.

The official native installation guide lists the build dependencies and deployment steps:
- [Installing Guacamole natively](https://guacamole.apache.org/doc/gug/guacamole-native.html)
- [Configuring Guacamole](https://guacamole.apache.org/doc/gug/configuring-guacamole.html)

### Enable JSON authentication

Download `guacamole-auth-json-1.6.0.tar.gz` from the official release page, extract it, and copy `guacamole-auth-json-1.6.0.jar` into `/etc/guacamole/extensions/`.

Generate a random key:

```bash
openssl rand -hex 16
```

The output must be exactly 32 hexadecimal characters. Store the same value in Guacamole and in HyperFamily. Do not use the example value from documentation.

Add to `/etc/guacamole/guacamole.properties`:

```properties
guacd-hostname: 127.0.0.1
guacd-port: 4822
json-secret-key: <32-character-hex-key>
```

Keep `guacd` bound to loopback/private networking. Do not expose TCP 4822 to user VLANs or the Internet. Restart Tomcat after installing the extension or changing `guacamole.properties`; `guacd` does not need to be restarted for JSON extension configuration changes.

### Publish Guacamole over HTTPS with WebSocket support

Place Guacamole behind a TLS reverse proxy and publish its base application path, commonly `https://guac.example.local/guacamole`. The proxy must forward HTTP requests and WebSocket upgrades to Tomcat and must not buffer the streaming connection. Example Nginx location:

```nginx
location /guacamole/ {
    proxy_pass http://127.0.0.1:8080/guacamole/;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Use a certificate trusted by the machine running the HyperFamily backend. Ensure the browser can reach the same HTTPS host and the `/guacamole/websocket-tunnel` endpoint. The HyperFamily application Content Security Policy permits WebSocket transport; network firewalls and the reverse proxy must also permit it.

The official [reverse proxy guide](https://guacamole.apache.org/doc/gug/reverse-proxy.html) describes WebSocket proxying and streaming requirements.

## Configure HyperFamily

1. In **Remote Desktop**, choose **Configure Guacamole**.
2. Enter the Guacamole base URL, including its context path (for example `https://guac.example.local/guacamole`).
3. Paste the same 32-character `json-secret-key` value used by Guacamole.
4. Save the settings. HyperFamily stores the shared key encrypted in its local database. The key is never returned by the settings API.
5. Assign an RDP credential to the Windows device in Credential Manager and ensure its management IP points to the Windows host.

The HyperFamily backend must be able to reach the Guacamole HTTPS endpoint. **guacd** must be able to reach every target Windows host on its configured RDP port (normally TCP 3389). Enable Remote Desktop on the Windows host and allow that traffic through Windows Defender Firewall and intervening network ACLs.

## Security notes

- Do not expose `guacd` port 4822 to the client network.
- Use HTTPS for Guacamole. HyperFamily allows plain HTTP only for a loopback test endpoint.
- Keep the 128-bit JSON secret private and rotate it in both systems together.
- Each launch JSON contains only one device connection and expires after two minutes. Guacamole then issues its own session token.
- The RDP password is decrypted only on the backend, included in the encrypted JSON payload sent to Guacamole, and is not included in the browser response.
- A Guacamole server must be deployed and reachable before the Connect with Guacamole action can work. The HyperFamily repository change does not install or provision the external Linux service.
