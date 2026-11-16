export const DISPATCH_MODE = {
  FTP_PTL: "FTP_PTL",
  COURIER: "COURIER",
  CARGO: "CARGO",
};

export const DEFAULT_WARRANTY_MONTHS = 36;

// Mirrors the products table after migrations 014 → 018.
// warranty_expiry / warranty_status are never stored — derived from grn_date + warranty_months.
export const productSchema = {
  table: "products",
  columns: {
    id: { type: "UUID", primaryKey: true, default: "gen_random_uuid()" },
    serial_number: { type: "VARCHAR(100)", required: true, unique: true },
    product_name: { type: "VARCHAR(255)", required: true },
    warranty_months: { type: "INTEGER", required: true, default: DEFAULT_WARRANTY_MONTHS },
    invoice_number: { type: "VARCHAR(100)" },
    invoice_date: { type: "DATE" },
    invoice_location: { type: "VARCHAR(255)" },
    grn_date: { type: "DATE" }, // warranty starts here; CHECK grn_date >= invoice_date
    grn_location: { type: "VARCHAR(255)" },
    dispatch_mode: { type: "VARCHAR(50)", enum: Object.values(DISPATCH_MODE) },
    courier_name: { type: "VARCHAR(100)" },
    tracking_number: { type: "VARCHAR(100)" },
    created_at: { type: "TIMESTAMPTZ", default: "NOW()" },
    updated_at: { type: "TIMESTAMPTZ", default: "NOW()" },
  },
};
