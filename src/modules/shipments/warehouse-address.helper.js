import { registerPickupLocation } from "../../common/services/shiprocket.service.js";

// The Aeidth warehouse — fixed physical address items are repaired at.
// It's the delivery destination for INBOUND shipments (dealer -> aeidth)
// and the pickup location for OUTBOUND shipments (aeidth -> dealer).
export const getWarehouseAddress = () => ({
  name: process.env.WAREHOUSE_NAME,
  phone: process.env.WAREHOUSE_PHONE,
  email: process.env.WAREHOUSE_EMAIL,
  address_line1: process.env.WAREHOUSE_ADDRESS_LINE1,
  city: process.env.WAREHOUSE_CITY,
  state: process.env.WAREHOUSE_STATE,
  pincode: process.env.WAREHOUSE_PINCODE,
});

// The warehouse's Shiprocket pickup_location nickname.
// - SHIPROCKET_WAREHOUSE_LOCATION set → that location already exists in the Shiprocket
//   panel; use it as-is, never register anything.
// - unset → register the env address once under the fixed nickname "aeidth-warehouse"
//   (re-registering the same nickname after a restart is treated as success, so no
//   duplicate locations pile up). If the warehouse address ever changes, set
//   SHIPROCKET_WAREHOUSE_LOCATION to the new location's nickname.
let cachedWarehousePickupLocation = process.env.SHIPROCKET_WAREHOUSE_LOCATION || null;

// refresh: Shiprocket didn't recognise the cached nickname (e.g. after switching Shiprocket
// accounts) — register "aeidth-warehouse" again. A location configured via
// SHIPROCKET_WAREHOUSE_LOCATION is never re-registered.
export const resolveWarehousePickupLocation = async ({ refresh = false } = {}) => {
  if (cachedWarehousePickupLocation && !(refresh && !process.env.SHIPROCKET_WAREHOUSE_LOCATION)) {
    return cachedWarehousePickupLocation;
  }
  const registered = await registerPickupLocation(getWarehouseAddress(), "aeidth-warehouse");
  cachedWarehousePickupLocation = registered.pickup_location;
  return cachedWarehousePickupLocation;
};
