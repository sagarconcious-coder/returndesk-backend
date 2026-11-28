import axios from "axios";
import logger from "../../config/logger.js";

const BASE_URL = "https://apiv2.shiprocket.in/v1/external";

// Every Shiprocket call gets a timeout, so a hung courier API can't hold an admin request open forever.
const http = axios.create({ baseURL: BASE_URL, timeout: 20_000 });

// In-memory token cache — Shiprocket tokens are valid for ~10 days, no need to log in every request

let cachedToken = null;
let tokenExpiresAt = 0;

const login = async () => {
  const response = await http.post("/auth/login", {
    email: process.env.SHIPROCKET_EMAIL,
    password: process.env.SHIPROCKET_PASSWORD,
  });

  cachedToken = response.data.token;
  tokenExpiresAt = Date.now() + 9 * 24 * 60 * 60 * 1000;
  return cachedToken;
};

const getToken = async () => {
  if (cachedToken && tokenExpiresAt > Date.now()) {
    return cachedToken;
  }
  return login();
};

// Authenticated POST. If Shiprocket rejects the cached token (revoked, password
// changed, expired early) log in again once and retry instead of failing for days.
const post = async (path, body) => {
  const send = async () =>
    http.post(path, body, { headers: { Authorization: `Bearer ${await getToken()}` } });
  try {
    return await send();
  } catch (error) {
    if (error.response?.status !== 401) throw error;
    cachedToken = null;
    tokenExpiresAt = 0;
    return send();
  }
};

// Returns the cheapest available courier rate for a pickup → delivery pincode pair
// TODO: keep this function , don't need now , but might add the functionality of repairing ,physical damage or out of warranty
// export const getShippingEstimate = async ({
//   pickupPincode,
//   deliveryPincode,
//   weight = 1,
// }) => {
//   logger.info("Running Shipping Estimate function");
//   const token = await getToken();

//   const response = await axios.get(`${BASE_URL}/courier/serviceability/`, {
//     headers: { Authorization: `Bearer ${token}` },
//     params: {
//       pickup_postcode: pickupPincode,
//       delivery_postcode: deliveryPincode,
//       weight,
//       cod: 0,
//     },
//   });

//   const couriers = response.data?.data?.available_courier_companies || [];
//   if (!couriers.length) {
//     const error = new Error("No courier serviceability found for this route");
//     error.statusCode = 422;
//     throw error;
//   }

//   const cheapest = couriers.reduce((min, c) =>
//     Number(c.rate) < Number(min.rate) ? c : min,
//   );
//   logger.info(
//     `Shiprocket estimate: ${pickupPincode} -> ${deliveryPincode} = ₹${cheapest.rate} (${cheapest.courier_name})`,
//   );

//   return {
//     rate: Number(cheapest.rate),
//     courier_name: cheapest.courier_name,
//     estimated_days: cheapest.estimated_delivery_days,
//   };
// };

// Turns a Shiprocket/axios error into one readable sentence.
// Shiprocket validation errors come back as { message: { field: ["msg", ...] } } or
// { errors: { field: [...] } } — flatten those instead of showing raw JSON to admins.
export const describeShiprocketError = (error, fallback = "Shiprocket request failed") => {
  const data = error?.response?.data;
  const flatten = (v) =>
    typeof v === "string"
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(flatten)
        : v && typeof v === "object"
          ? Object.values(v).flatMap(flatten)
          : [];
  const parts = [...flatten(data?.message), ...flatten(data?.errors)].map((m) => m.trim()).filter(Boolean);
  if (parts.length) return [...new Set(parts)].join(" ");
  if (typeof data === "string" && data.trim() && data.length < 300) return data.trim();
  return error?.message || fallback;
};

// createOrder tags this error code when Shiprocket doesn't know the pickup_location —
// e.g. a location added a moment ago, or one cached from a different Shiprocket account.
export const WRONG_PICKUP_LOCATION = "WRONG_PICKUP_LOCATION";
const isWrongPickupLocation = (message) => /wrong pickup location/i.test(message || "");

// Registers a pickup address as a Shiprocket pickup location.
// address: { name, email, phone, address_line1, city, state, pincode }
// nickname: a stable name for this address (the warehouse, a dealer, or one RMA's custom
// address), so retries and restarts reuse one location instead of piling up new ones.
// Returns the registered pickup_location nickname to use on orders.
export const registerPickupLocation = async (address, nickname = `pickup-${Date.now()}`) => {
  // Shiprocket caps the nickname length; keep it short and free of odd characters
  const pickup_location = String(nickname).replace(/[^A-Za-z0-9-]/g, "-").slice(0, 36);

  try {
    await post("/settings/company/addpickup", {
      pickup_location,
      name: address.name,
      email: address.email,
      phone: address.phone,
      address: address.address_line1,
      city: address.city,
      state: address.state,
      country: "India",
      pin_code: address.pincode,
    });
  } catch (error) {
    // Same nickname registered on an earlier attempt — that location is still usable
    if (/already\s+(exist|in use|taken|added)/i.test(describeShiprocketError(error, ""))) {
      return { pickup_location };
    }
    logger.error(
      `Shiprocket addpickup failed: ${JSON.stringify(error.response?.data || error.message)}`,
    );
    throw error;
  }

  logger.info(`Shiprocket pickup location registered: ${pickup_location}`);
  return { pickup_location };
};

// Creates a Shiprocket adhoc order for a shipment. Assigning the AWB and booking the
// pickup are separate steps (assignAwb / generatePickup) so each can be retried alone.
// customer: { name, email, phone, address_line1, city, state, pincode } — the delivery address
// parcel: { weight_kg, length_cm, breadth_cm, height_cm } — the packed unit's real size
export const createOrder = async ({ pickup_location, order_id, customer, parcel }) => {
  // Shiprocket requires first/last name as separate fields
  const nameParts = (customer.name || "").trim().split(/\s+/);
  const billing_customer_name = nameParts[0] || "Dealer";
  const billing_last_name =
    nameParts.length > 1 ? nameParts.slice(1).join(" ") : "NA";

  let orderRes;
  try {
    orderRes = await post(
      "/orders/create/adhoc",
      {
        order_id: String(order_id),
        order_date: istDateTime(),
        pickup_location,
        billing_customer_name,
        billing_last_name,
        billing_address: customer.address_line1,
        billing_city: customer.city,
        billing_pincode: customer.pincode,
        billing_state: customer.state,
        billing_country: "India",
        billing_email: customer.email,
        billing_phone: customer.phone,
        shipping_is_billing: true,
        order_items: [
          {
            name: "RMA Return Item",
            sku: "RMA-RETURN",
            units: 1,
            selling_price: 1,
          },
        ],
        payment_method: "Prepaid",
        sub_total: 1,
        length: parcel.length_cm,
        breadth: parcel.breadth_cm,
        height: parcel.height_cm,
        weight: parcel.weight_kg,
      },
    );
  } catch (error) {
    logger.error(
      `Shiprocket orders/create/adhoc failed: ${JSON.stringify(error.response?.data || error.message)}`,
    );
    if (isWrongPickupLocation(describeShiprocketError(error, ""))) error.code = WRONG_PICKUP_LOCATION;
    throw error;
  }

  const shipment_id = orderRes.data?.shipment_id;
  const shiprocket_order_id = orderRes.data?.order_id;
  if (!shipment_id) {
    // Full response in the log; only Shiprocket's own message goes to the admin screen
    // (it can carry the account's whole pickup-location list in `data`).
    logger.error(`Shiprocket order creation returned no shipment_id: ${JSON.stringify(orderRes.data)}`);
    const reason = typeof orderRes.data?.message === "string" ? orderRes.data.message.trim() : "";
    const error = new Error(`Shiprocket could not create the order${reason ? `: ${reason}` : ""}`);
    if (isWrongPickupLocation(reason)) error.code = WRONG_PICKUP_LOCATION;
    throw error;
  }

  logger.info(`Shiprocket order created for ${order_id}: shipment_id=${shipment_id}`);

  return {
    shipment_id: String(shipment_id),
    order_id: shiprocket_order_id ? String(shiprocket_order_id) : null,
  };
};

// Shiprocket expects the order date in local (IST) time as "YYYY-MM-DD HH:mm:ss"
const istDateTime = (date = new Date()) =>
  new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");

// Cancels a Shiprocket order (used when an admin cancels a pickup that was
// already requested). Takes Shiprocket's own order_id — NOT our order_id
// param above and NOT the shipment_id — that's what their /orders/cancel
// endpoint expects.
export const cancelOrder = async (shiprocket_order_id) => {
  try {
    await post("/orders/cancel", { ids: [Number(shiprocket_order_id)] });
  } catch (error) {
    logger.error(
      `Shiprocket orders/cancel failed: ${JSON.stringify(error.response?.data || error.message)}`,
    );
    throw error;
  }

  logger.info(`Shiprocket order cancelled: ${shiprocket_order_id}`);
};

// Assigns a courier/AWB to an already-created Shiprocket order (shipment_id).
// Split out so a retry that already has an order can skip re-creating it and
// just retry this step. Returns { awb_code, courier_name, error } — Shiprocket can respond
// 200 OK but still fail to assign a courier (e.g. low wallet balance, no
// serviceable courier), so that failure reason is returned rather than thrown,
// for the caller to persist somewhere the admin can see it.
export const assignAwb = async (shipment_id) => {
  let awbRes;
  try {
    awbRes = await post("/courier/assign/awb", { shipment_id });
  } catch (error) {
    const message = error.response?.data?.awb_assign_error || describeShiprocketError(error);
    logger.error(
      `Shiprocket courier/assign/awb failed: ${JSON.stringify(error.response?.data || error.message)}`,
    );
    return { awb_code: null, courier_name: null, error: message };
  }

  const awb_code = awbRes.data?.response?.data?.awb_code || null;
  if (!awb_code) {
    const message =
      awbRes.data?.response?.data?.awb_assign_error ||
      (awbRes.data?.message && describeShiprocketError({ response: { data: awbRes.data } })) ||
      "Shiprocket did not assign a courier/AWB";
    logger.warn(
      `Shiprocket assign/awb returned no AWB for shipment ${shipment_id}: ${JSON.stringify(awbRes.data)}`,
    );
    return { awb_code: null, courier_name: null, error: message };
  }
  const courier_name = awbRes.data?.response?.data?.courier_name || null;
  return { awb_code, courier_name, error: null };
};

// Books the courier's pickup for a shipment that already has an AWB. Without this
// step Shiprocket has an order and a label, but no courier is ever sent to collect it.
// Returns { scheduled_for, token, error } — like assignAwb, a refusal is returned, not thrown.
export const generatePickup = async (shipment_id) => {
  let res;
  try {
    res = await post("/courier/generate/pickup", { shipment_id: [Number(shipment_id)] });
  } catch (error) {
    const message = describeShiprocketError(error, "Shiprocket pickup request failed");
    // Asking twice for the same shipment isn't a failure — the pickup is already booked
    if (/already/i.test(message)) return { scheduled_for: null, token: null, error: null };
    logger.error(
      `Shiprocket courier/generate/pickup failed: ${JSON.stringify(error.response?.data || error.message)}`,
    );
    return { scheduled_for: null, token: null, error: message };
  }

  const data = res.data || {};
  if (Number(data.pickup_status) !== 1) {
    const message = describeShiprocketError({ response: { data } }, "Shiprocket did not schedule the pickup");
    if (/already/i.test(message)) return { scheduled_for: null, token: null, error: null };
    logger.warn(`Shiprocket generate/pickup returned no pickup for shipment ${shipment_id}: ${JSON.stringify(data)}`);
    return { scheduled_for: null, token: null, error: message };
  }
  return {
    scheduled_for: data.response?.pickup_scheduled_date || null,
    token: data.response?.pickup_token_number ? String(data.response.pickup_token_number) : null,
    error: null,
  };
};

// mitravaruntech@gmail.com
// @NZG3iG$j7!&x$F
// company name - seller
// 201305
