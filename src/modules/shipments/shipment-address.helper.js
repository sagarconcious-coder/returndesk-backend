import { registerPickupLocation } from "../../common/services/shiprocket.service.js";
import { updateDealerShiprocketPickupLocation } from "../dealers/dealer.repository.js";
import { addressProblems, normalizeIndianMobile } from "../../common/utils/address.util.js";

/////////////////////////////////////////////// 1) Resolves the pickup address to use for an RMA:
// the (dealer's registered profile address)(or the custom address entered for this RMA)
export const resolvePickupAddress = (dealer, rma) =>
  rma.pickup_same_as_profile
    ? {
        address_line1: dealer.address_line1,
        city: dealer.city,
        state: dealer.state,
        pincode: dealer.pincode,
        name: dealer.full_name,
        phone: dealer.mobile,
        email: dealer.email,
      }
    : {
        address_line1: rma.pickup_address_line1,
        city: rma.pickup_city,
        state: rma.pickup_state,
        pincode: rma.pickup_pincode,
        name: dealer.full_name,
        phone: rma.pickup_phone || dealer.mobile, // contact at that address; older RMAs fall back to the dealer
        email: dealer.email,
      };

/////////////////////////////////////////////// 1b) Resolves the delivery address for an outbound (warehouse -> dealer) shipment:
// the shipment's own return address override (admin-entered at ship-back
// time) if one was set, otherwise the same address the item was picked up
// from (dealer's profile, or the RMA's custom pickup address).
export const resolveReturnAddress = (dealer, rma, shipment) =>
  shipment.return_address_same_as_pickup
    ? resolvePickupAddress(dealer, rma)
    : {
        address_line1: shipment.return_address_line1,
        city: shipment.return_address_city,
        state: shipment.return_address_state,
        pincode: shipment.return_address_pincode,
        name: dealer.full_name,
        phone: dealer.mobile,
        email: dealer.email,
      };

// Resolves the Shiprocket pickup_location nickname for an address, reusing
// the dealer's cached location when the RMA uses the dealer's profile
// address (and caching a freshly registered one back onto the dealer), or
// registering a fresh one-off location for a custom RMA address.
// refresh: ignore the dealer's cached location and register the address again (used when
// Shiprocket doesn't recognise the cached one, e.g. after switching Shiprocket accounts).
export const resolveShiprocketPickupLocation = async (dealer, rma, address, { refresh = false } = {}) => {
  if (rma.pickup_same_as_profile && dealer.shiprocket_pickup_location && !refresh) {
    return dealer.shiprocket_pickup_location;
  }

  // A custom RMA address never changes, so give it a stable nickname — retries then reuse
  // the same Shiprocket location. Profile addresses can change, so they get a fresh one
  // (cached on the dealer, and cleared when their profile address changes).
  const registered = await registerPickupLocation(
    address,
    rma.pickup_same_as_profile ? undefined : `rma-${rma.rma_number}`,
  );
  const pickupLocation = registered.pickup_location;

  if (rma.pickup_same_as_profile) {
    await updateDealerShiprocketPickupLocation(dealer.id, pickupLocation);
  }

  return pickupLocation;
};

/////////////////////////////////////////////// 2) Pre-flight check before sending an address to Shiprocket.
// Fails fast with a message that says *whose* data to fix, instead of a raw courier error.
// Returns a copy of the address with the phone normalised to 10 digits.
export const assertShippableAddress = (address, { source }) => {
  const problems = addressProblems(address);
  if (problems.length) {
    const fix = {
      profile: "Ask the dealer to correct their profile address/phone, then retry.",
      rma: "This RMA's custom pickup address or contact phone is incomplete (RMAs without a contact phone use the dealer's profile mobile).",
      return: "Edit the return address (or the dealer's profile) and retry.",
    }[source];
    const error = new Error(`Address can't be used for shipping: ${problems.join("; ")}. ${fix}`);
    error.statusCode = 400;
    throw error;
  }
  return { ...address, phone: normalizeIndianMobile(address.phone) };
};

// Message to store / show for a failed Shiprocket step: our own 4xx messages as-is,
// courier errors flattened into readable text.
export const shippingErrorMessage = (error, describe) => (error.statusCode ? error.message : describe(error));
