import { successResponse } from "../../common/utils/response.util.js";
import {
  verifyProductBySerial,
  registerProduct,
  registerProductsBulk,
  updateProduct,
  deleteProduct,
  getProducts,
} from "./product.service.js";

// GET /api/products/verify/:serial
export const verifyProductController = async (req, res, next) => {
  try {
    const { serial } = req.params;
    const dealer_id = req.user?.dealer_id;
    const result = await verifyProductBySerial(serial, dealer_id);
    successResponse(res, result, "Product verified successfully");
  } catch (error) {
    next(error);
  }
};

// POST /api/admin/products
export const registerProductController = async (req, res, next) => {
  try {
    const {
      serial_number,
      product_name,
      warranty_months,
      invoice_number,
      invoice_date,
      invoice_location,
      grn_date,
      grn_location,
      dispatch_mode,
      courier_name,
      tracking_number,
    } = req.body;
    const product = await registerProduct({
      serial_number,
      product_name,
      warranty_months,
      invoice_number,
      invoice_date,
      invoice_location,
      grn_date,
      grn_location,
      dispatch_mode,
      courier_name,
      tracking_number,
    });

    successResponse(res, product, "Product registered successfully", 201);
  } catch (error) {
    next(error);
  }
};

// GET /api/admin/products?search=&page=&limit=
export const getProductsController = async (req, res, next) => {
  try {
    const { search, page, limit } = req.query;
    const result = await getProducts({ search, page, limit });
    successResponse(res, result, "Products fetched successfully");
  } catch (error) {
    next(error);
  }
};

// POST /api/admin/products/bulk  { products: [{ serial_number, product_name, invoice_number, invoice_date, ... }] }
export const registerProductsBulkController = async (req, res, next) => {
  try {
    const result = await registerProductsBulk(req.body?.products);
    successResponse(res, result, `${result.created} products registered`, 201);
  } catch (error) {
    next(error);
  }
};

// PUT /api/admin/products/:id
export const updateProductController = async (req, res, next) => {
  try {
    const product = await updateProduct(req.params.id, req.body);
    successResponse(res, product, "Product updated successfully");
  } catch (error) {
    next(error);
  }
};

// DELETE /api/admin/products/:id
export const deleteProductController = async (req, res, next) => {
  try {
    const result = await deleteProduct(req.params.id);
    successResponse(res, result, "Product deleted successfully");
  } catch (error) {
    next(error);
  }
};
