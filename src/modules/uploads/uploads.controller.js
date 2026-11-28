import { saveUpload } from "./uploads.service.js";
import { successResponse } from "../../common/utils/response.util.js";

///////////      POST /api/uploads   (multipart/form-data, field "file")
export const uploadFileController = async (req, res, next) => {
  try {
    const dealerId = req.user?.dealerId || req.user?.dealer_id;

    if (!dealerId) {
      const error = new Error("Dealer id is missing from token");
      error.statusCode = 401;
      throw error;
    }
    if (!req.file) {
      const error = new Error('No file received — send it as multipart/form-data in the "file" field');
      error.statusCode = 400;
      throw error;
    }

    const result = await saveUpload(dealerId, req.file);
    successResponse(res, result, "File uploaded");
  } catch (error) {
    next(error);
  }
};
