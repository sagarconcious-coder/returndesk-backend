# Simulation context — shiprocket-pickup

Generated 2026-11-28 from mocks: `postman/mocks/shiprocket`.
This file is how the next session starts without redoing the setup. Update it when
something you relied on turns out wrong.

## Purpose

Stands in for the Shiprocket external API (`apiv2.shiprocket.in`, `/v1/external/*`) so the
RMA courier flow can run end to end without creating real orders, pickups or charges:
login → addpickup → orders/create/adhoc → courier/assign/awb → courier/generate/pickup,
for both the inbound (dealer → warehouse) and outbound (warehouse → dealer) legs.
Unblocks testing `src/modules/shipments/courier-booking.helper.js` (incl. the
"Wrong Pickup location" recovery), pickup-location caching, and the tracking webhook
(`POST /api/webhooks/courier-tracking`, driven directly — it is our endpoint, not Shiprocket's).

## Execution

```sh
# 1. a throwaway Postgres (never the production RDS); Docker if running, else a local cluster:
initdb -D <dir> -U postgres -A trust -E UTF8
pg_ctl -D <dir> -o "-p 55432 -c listen_addresses=127.0.0.1" -l <dir>.log start
createdb -h 127.0.0.1 -p 55432 -U postgres aeidth_rma_sim
DATABASE_URL=postgres://postgres@127.0.0.1:55432/aeidth_rma_sim DB_SSL=false DB_SSL_CA= node database/migrate.js

# 2. the simulation, behind the forward proxy (code keeps its real base URL)
postman simulation run postman/simulations/shiprocket-pickup/shiprocket-pickup.sim.yaml \
  --proxy --output ndjson > sim.ndjson 2> sim.err &
#    the CA is minted per run — read its path from the log, never hard-code it:
export NODE_EXTRA_CA_CERTS=$(grep -oE 'NODE_EXTRA_CA_CERTS=[^ ]+' sim.ndjson | head -1 | cut -d= -f2)

# 3. the backend, every variable set explicitly so nothing real is read from .env
#    (dotenv never overrides a variable already set — check the log says "injected env (0)")
PORT=5055 NODE_ENV=development DATABASE_URL=... DB_SSL=false DB_SSL_CA= \
JWT_SECRET=<32+ chars> OTP_SECRET=<32+ chars> RESEND_API_KEY= GMAIL_USER=sim@example.invalid GMAIL_APP_PASSWORD=x \
SHIPROCKET_EMAIL=sim-api@example.com SHIPROCKET_PASSWORD=sim SHIPROCKET_WEBHOOK_SECRET=<16+ chars> SHIPROCKET_WAREHOUSE_LOCATION= \
WAREHOUSE_*=<any valid address, 6-digit pincode> SFTP_HOST=127.0.0.1 SFTP_USER=x SFTP_PASSWORD=x SFTP_BASE_DIR=/ FILES_PUBLIC_URL=http://localhost/files \
HTTPS_PROXY=http://127.0.0.1:7001 HTTP_PROXY=http://127.0.0.1:7001 NO_PROXY=localhost,127.0.0.1 \
node server.js

# 4. prove it's up:  curl http://127.0.0.1:5055/health  →  {"success":true,"status":"ok"}
#    mock state:     curl -k -x http://127.0.0.1:7001 https://apiv2.shiprocket.in/__sim/state

# stop
pkill -INT -f "simulation run .*shiprocket-pickup.sim.yaml"
```

Test data the flow needs (seed straight into the test DB): an `admins` row (SUPER_ADMIN),
an `ACTIVE` dealer with a full address + 10-digit mobile, and `products` rows **with a
`grn_date`** — without one RMA creation fails "warranty has not started".

## Assumptions

- **Requests with no matching mock are forwarded to the real host.**
  A passing run may have hit production. Check what got called for destinations
  you didn't expect and treat them as unmocked.

- **Mocks do not hot-reload.**
  Restart the simulation after editing a handler. Restarting the service is not enough.
  Mock state (pickup locations, orders) also survives backend restarts until the simulation stops.

- **Only HTTP dependencies are simulated.**
  Databases, caches and queues must run as real local instances. Email is SMTP — give it
  dummy credentials so nothing is sent; failures are caught and logged.

- **A just-added pickup location is briefly unusable (status: unknown for real Shiprocket).**
  Seen live on 2026-11-28: addpickup succeeded and an order in the same second got HTTP 200
  "Wrong Pickup location entered…" although the location was listed as status 1. The mock
  models this with a 2 s settle window. Real cause not confirmed — could be propagation
  delay or the unverified pickup phone (`phone_verified: 0`). The real settle time is unknown;
  the app waits 4 s. Settle against the real API before relying on one retry being enough.

- **"Wrong Pickup location" arrives as HTTP 200 with no shipment_id (status: supported, live).**
  Seen in the production log 2026-11-28 (`orders/create/adhoc`, account 10934621). The
  app detects it by message text (`/wrong pickup location/i`) — a reworded message breaks detection.

- **Re-adding an existing nickname fails with "…already in use" (status: unknown for real Shiprocket).**
  The app treats /already (exist|in use|taken|added)/ as success. The mock says
  "Address nick name already in use"; the real wording was not observed.

- **Pickup locations belong to one Shiprocket account (status: supported, live).**
  After switching accounts, a dealer's saved nickname was unknown to the new account
  (2026-11-28). The app now re-registers on "Wrong Pickup location".

- **Webhook payloads carry `awb` + `current_status` text (status: unknown for real Shiprocket).**
  Driven by hand here with the statuses in `SHIPROCKET_STATUS_MAP` (pickup.service.js). The
  real payload shape/wording was not captured in this session.

## Observations

<!-- begin:observations -->
Run 2026-11-28 (commit c5dca5d + uncommitted changes, Postman CLI 1.77.0), driver: a
node script calling the local API (scratchpad `flow.mjs`, not committed). All 5 Shiprocket
endpoints got traffic; nothing unmocked was called. 3 scenarios, all checks passed:

- **A — first pickup for a dealer:** addpickup → order rejected (settle window) → 4 s retry →
  order, AWB, pickup booked → SCHEDULED; webhooks PICKED UP → IN TRANSIT → OUT FOR DELIVERY →
  DELIVERED; repair start/complete; outbound (warehouse `aeidth-warehouse`) → DELIVERED.
- **C — second RMA, same dealer:** saved location reused, no addpickup, pickup in ~70 ms.
- **B — saved location from another account:** rejected twice → re-registered → order created
  (~8.1 s); dealer's saved location replaced.
- Webhook with a wrong secret → 401.

Surprise found and fixed: `getDealerById` did not select `shiprocket_pickup_location`, so the
saved location was never read and **every pickup registered a new Shiprocket address**
(explains ~25 duplicate `pickup-…` entries in the live account). Not exercised: the final
"verify the phone number" error after all retries fail.
<!-- end:observations -->
