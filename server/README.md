# Bragg Manager store

Serves the website in `../landing`, takes payment through Paystack, and checks licence keys.
The app expects it at the address in `src/shared/store.ts` (`https://manager.bragglabs.com.ng`).

## Set up (Linux server with nginx and Node 20+)

1. **DNS:** add an A record for `manager.bragglabs.com.ng` pointing at the server.
2. **Code:** put this repo's `server/` and `landing/` folders side by side in `/opt/bragg-store/`.
3. **Settings:** create `/etc/bragg-store.env`, readable by root only (`chmod 600`). Never commit it.

   ```
   PAYSTACK_SECRET_KEY=sk_live_...
   PUBLIC_URL=https://manager.bragglabs.com.ng
   DATA_FILE=/var/lib/bragg-store/devices.json
   ```

4. **Service:** create `/etc/systemd/system/bragg-store.service`, then run `systemctl enable --now bragg-store`.

   ```
   [Service]
   ExecStart=/usr/bin/node /opt/bragg-store/server/server.js
   EnvironmentFile=/etc/bragg-store.env
   DynamicUser=yes
   StateDirectory=bragg-store
   Restart=always
   [Install]
   WantedBy=multi-user.target
   ```

5. **nginx:** add a site, then run `certbot --nginx -d manager.bragglabs.com.ng` for HTTPS.

   ```
   server {
     server_name manager.bragglabs.com.ng;
     location / {
       proxy_pass http://127.0.0.1:8787;
       proxy_set_header X-Real-IP $remote_addr;
     }
   }
   ```

6. **Check:** `https://manager.bragglabs.com.ng/healthz` should show `{"ok":true}`.

## Test before going live

Use your `sk_test_` key with `ALLOW_TEST_PAYMENTS=1`, buy with a Paystack test card, and activate the key in the app.
Then switch to the live key and remove `ALLOW_TEST_PAYMENTS`. Test keys stop working at that point.

## Everyday support

- **Customer lost their key:** find the payment in the Paystack dashboard. Its reference (`BRAGG-…`) is the key.
- **Refund:** refund it in Paystack. The app drops Pro at its next online launch.
- **Changing the price:** update `PRICE_KOBO` here, `PRICE` in `src/shared/store.ts`, and `landing/index.html`. Before raising it,
  note that keys bought below `PRICE_KOBO` stop validating: keep the old amount as the minimum in `paymentState`.
- **Back up** `devices.json`. Losing it only resets the two-device count.
