/**
 * Stand-in for the Shiprocket external API (https://apiv2.shiprocket.in/v1/external),
 * covering only the calls the RMA pickup / return flow makes:
 *
 *   POST /v1/external/auth/login
 *   POST /v1/external/settings/company/addpickup
 *   POST /v1/external/orders/create/adhoc
 *   POST /v1/external/courier/assign/awb
 *   POST /v1/external/courier/generate/pickup
 *
 * Behaviour modelled on what the live API was observed to do:
 * - A pickup location added less than SETTLE_MS ago, or never added to this account,
 *   makes orders/create/adhoc answer HTTP 200 with "Wrong Pickup location entered…" and
 *   the account's location list in `data` — and no shipment_id (seen live 2026-11-28).
 * - Re-adding an existing nickname fails with "already in use".
 * Anything else answers 501 so an unmodelled call is obvious.
 *
 * GET /__sim/state shows what the mock holds (pickup locations, orders).
 */
const http = require("http");
const PORT = process.env.PORT || 4510;
const JSON_HEADER = { "Content-Type": "application/json" };
const BASE = "/v1/external";
const SETTLE_MS = 2000; // a new pickup location is unusable for this long

const KEY = (k) => `shiprocket_${k}`; // pm.state keys are shared by all members — prefix them

const send = (res, status, body) => {
  res.writeHead(status, JSON_HEADER);
  res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const { method } = req;
  const url = new URL(req.url, "http://x").pathname;
  const body = readJson(req);

  const locations = (await pm.state.get(KEY("locations"))) || {};
  const orders = (await pm.state.get(KEY("orders"))) || {};
  const seq = (await pm.state.get(KEY("seq"))) || 1000;

  if (method === "GET" && url === "/__sim/state") {
    return send(res, 200, { locations, orders });
  }

  // @endpoint POST /v1/external/auth/login
  if (method === "POST" && url === `${BASE}/auth/login`) {
    const b = await body;
    if (!b.email || !b.password) {
      return send(res, 403, { message: "Invalid email and password combination", status_code: 403 });
    }
    return send(res, 200, {
      company_id: 999001,
      email: b.email,
      first_name: "API",
      last_name: "USER",
      token: `sim-token-${Date.now()}`,
    });
  }

  // Every other call needs the token from login
  if (!/^Bearer sim-token-/.test(req.headers.authorization || "")) {
    return send(res, 401, { message: "Token not provided or invalid", status_code: 401 });
  }

  // @endpoint POST /v1/external/settings/company/addpickup
  if (method === "POST" && url === `${BASE}/settings/company/addpickup`) {
    const b = await body;
    if (!b.pickup_location || !b.address || !b.pin_code || !b.phone) {
      return send(res, 422, { message: "The given data was invalid.", errors: { pickup_location: ["Required fields missing"] }, status_code: 422 });
    }
    if (locations[b.pickup_location]) {
      return send(res, 422, { message: "Address nick name already in use", status_code: 422 });
    }
    locations[b.pickup_location] = { ...b, added_at: Date.now(), status: 1 };
    await pm.state.set(KEY("locations"), locations);
    return send(res, 200, {
      success: true,
      address: { company_id: 999001, pickup_code: b.pickup_location, address: b.address, pin_code: b.pin_code },
      pickup_id: Object.keys(locations).length,
      company_name: "Sim Co",
    });
  }

  // @endpoint POST /v1/external/orders/create/adhoc
  if (method === "POST" && url === `${BASE}/orders/create/adhoc`) {
    const b = await body;
    const loc = locations[b.pickup_location];
    if (!loc || Date.now() - loc.added_at < SETTLE_MS) {
      return send(res, 200, {
        message: "Wrong Pickup location entered. Please choose one location from the data given",
        data: { data: Object.values(locations).map((l) => ({ pickup_location: l.pickup_location, pin_code: l.pin_code, status: l.status })) },
      });
    }
    for (const f of ["order_id", "billing_pincode", "billing_phone", "length", "breadth", "height", "weight"]) {
      if (b[f] === undefined || b[f] === null || b[f] === "") {
        return send(res, 422, { message: "The given data was invalid.", errors: { [f]: [`The ${f} field is required.`] }, status_code: 422 });
      }
    }
    if (Object.values(orders).some((o) => o.channel_order_id === String(b.order_id))) {
      return send(res, 422, { message: "Order Id already exists", status_code: 422 });
    }
    const order_id = seq + 1;
    const shipment_id = seq + 2;
    orders[shipment_id] = { order_id, shipment_id, channel_order_id: String(b.order_id), pickup_location: b.pickup_location, billing_pincode: b.billing_pincode };
    await pm.state.set(KEY("orders"), orders);
    await pm.state.set(KEY("seq"), seq + 2);
    return send(res, 200, { order_id, shipment_id, status: "NEW", status_code: 1, onboarding_completed_now: 0, awb_code: "", courier_company_id: "", courier_name: "" });
  }

  // @endpoint POST /v1/external/courier/assign/awb
  if (method === "POST" && url === `${BASE}/courier/assign/awb`) {
    const b = await body;
    const order = orders[b.shipment_id];
    if (!order) return send(res, 400, { message: "Invalid shipment id", status_code: 400 });
    order.awb_code = order.awb_code || `1490812${String(order.shipment_id).padStart(6, "0")}`; // looks like a real courier AWB
    await pm.state.set(KEY("orders"), orders);
    return send(res, 200, {
      awb_assign_status: 1,
      response: { data: { awb_code: order.awb_code, courier_name: "Delhivery Surface", shipment_id: order.shipment_id } },
    });
  }

  // @endpoint POST /v1/external/courier/generate/pickup
  if (method === "POST" && url === `${BASE}/courier/generate/pickup`) {
    const b = await body;
    const id = Array.isArray(b.shipment_id) ? b.shipment_id[0] : b.shipment_id;
    const order = orders[id];
    if (!order || !order.awb_code) return send(res, 400, { message: "AWB not assigned for this shipment", status_code: 400 });
    if (order.pickup_token) return send(res, 400, { message: "Already in Pickup Queue.", status_code: 400 });
    order.pickup_token = `SIMPICK${id}`;
    await pm.state.set(KEY("orders"), orders);
    return send(res, 200, {
      pickup_status: 1,
      response: { pickup_scheduled_date: "2026-11-29 10:00:00", pickup_token_number: `Reference No: ${order.pickup_token}`, status: 3 },
    });
  }

  send(res, 501, { error: "Not modelled", message: `${method} ${url} is not modelled by this Shiprocket stand-in.` });
});

function readJson(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        resolve({});
      }
    });
  });
}

server.listen(PORT, () => console.log(`Shiprocket stand-in on port ${PORT}`));
