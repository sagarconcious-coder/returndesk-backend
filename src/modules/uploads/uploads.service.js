import { randomUUID } from "crypto";
import { posix } from "path";
import logger from "../../config/logger.js";
import { env } from "../../config/env.js";
import { withSftp, remotePath } from "../../config/sftp.js";

const MB = 1024 * 1024;

// Largest file any type may have — multer stops reading the request beyond this
export const MAX_UPLOAD_SIZE = 10 * MB;

// RMA attachments are evidence photos/videos/PDFs of the defective product, plus voice notes.
// The stored extension comes from this map, never from the user's file name, so a file is
// always served with the type it was accepted as (no .html / .svg sneaking in → no stored XSS).
const ALLOWED_TYPES = {
  "image/jpeg": { ext: "jpg", maxSize: 2 * MB, label: "Photos" },
  "image/png": { ext: "png", maxSize: 2 * MB, label: "Photos" },
  "image/webp": { ext: "webp", maxSize: 2 * MB, label: "Photos" },
  "image/gif": { ext: "gif", maxSize: 2 * MB, label: "Photos" },
  "image/heic": { ext: "heic", maxSize: 2 * MB, label: "Photos" },
  "image/heif": { ext: "heif", maxSize: 2 * MB, label: "Photos" },
  "application/pdf": { ext: "pdf", maxSize: 5 * MB, label: "PDFs" },
  "audio/webm": { ext: "webm", maxSize: 5 * MB, label: "Voice notes" }, // Chrome/Firefox MediaRecorder
  "audio/mp4": { ext: "m4a", maxSize: 5 * MB, label: "Voice notes" }, // Safari MediaRecorder
  "video/mp4": { ext: "mp4", maxSize: 10 * MB, label: "Videos" },
  "video/quicktime": { ext: "mov", maxSize: 10 * MB, label: "Videos" },
};
const ALLOWED_EXTS = [...new Set(Object.values(ALLOWED_TYPES).map((t) => t.ext))].join("|");

// Uploads land in tmp/ first; a cron job on the file server deletes tmp/ files older than 1 day.
// Only files attached to a created RMA get moved out to rma-attachments/, so uploads abandoned
// by a reload or removed before submit clean themselves up.
const TMP_PREFIX = "tmp/";
const tmpFolder = (dealerId) => `${TMP_PREFIX}rma-attachments/${dealerId}/`;
const UPLOAD_NAME = new RegExp(`^[0-9a-f-]{36}\\.(${ALLOWED_EXTS})$`);

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });

// mkdir -p that tolerates a parallel request creating the same folder first: a dealer
// dropping several files at once fires several uploads, and all but one mkdir lose that race.
const ensureDir = async (sftp, dir) => {
  try {
    await sftp.mkdir(dir, true);
  } catch (error) {
    if ((await sftp.exists(dir)) !== "d") throw error;
  }
};

//-----------------------////////////////////////////// Main function (store an uploaded file)
// file = multer's in-memory file { originalname, mimetype, size, buffer }
export const saveUpload = async (dealerId, file) => {
  const type = ALLOWED_TYPES[file.mimetype];
  if (!type) {
    throw badRequest(
      `Unsupported file type: ${file.mimetype}. Allowed: images, PDF, MP4/MOV video, and WebM/MP4 audio notes.`,
    );
  }
  if (file.size > type.maxSize) {
    throw badRequest(`${type.label} can be at most ${type.maxSize / MB} MB — ${file.originalname} is too large`);
  }

  const key = `${tmpFolder(dealerId)}${randomUUID()}.${type.ext}`;
  await withSftp(async (sftp) => {
    await ensureDir(sftp, posix.dirname(remotePath(key)));
    await sftp.put(file.buffer, remotePath(key));
  });
  return { key };
};
//--------------------////////////////////////////////////

/////////////// Function to check the key
// Verifies attachments the client says it uploaded, before they're saved on an RMA.
// Client sends { file_name, key, kind } — never a file_url; we build that ourselves.
// productSerial (already verified by the caller) goes into the stored file name:
// rma-attachments/<dealerId>/<SERIAL>_<uuid>.<ext> — the uuid keeps the public URL unguessable.
export const verifyUploadedAttachments = async (dealerId, attachments = [], productSerial = "") => {
  const serialPrefix = String(productSerial).replace(/[^A-Za-z0-9-]/g, "_").slice(0, 64);
  const prefix = tmpFolder(dealerId);

  for (const { file_name, key } of attachments) {
    // Only this dealer's own tmp/ uploads, in exactly the shape saveUpload creates
    if (typeof key !== "string" || !key.startsWith(prefix) || !UPLOAD_NAME.test(key.slice(prefix.length))) {
      throw badRequest(`Invalid attachment key for file ${file_name}`);
    }
  }
  if (new Set(attachments.map((a) => a.key)).size !== attachments.length) {
    throw badRequest("The same file was attached more than once");
  }

  return withSftp(async (sftp) => {
    const verified = [];
    try {
      for (const { file_name, key, kind } of attachments) {
        // The upload may have failed, or tmp/ may have been cleaned up since
        if (!(await sftp.exists(remotePath(key)))) {
          throw badRequest(`${file_name} was not uploaded - Please upload it again`);
        }

        // Move out of tmp/ so the cleanup job doesn't delete it:
        // tmp/rma-attachments/<dealer>/<uuid>.jpg -> rma-attachments/<dealer>/<SERIAL>_<uuid>.jpg
        const tmpName = posix.basename(key);
        const finalKey = posix.join(
          posix.dirname(key.slice(TMP_PREFIX.length)),
          serialPrefix ? `${serialPrefix}_${tmpName}` : tmpName,
        );
        await ensureDir(sftp, posix.dirname(remotePath(finalKey)));
        await sftp.rename(remotePath(key), remotePath(finalKey));

        verified.push({
          file_name,
          kind: kind === "audio" ? "audio" : "file",
          file_url: `${env.FILES_PUBLIC_URL}/${finalKey}`,
          key: finalKey,
          tmp_key: key, // where it came from — used to move it back if the RMA save fails
        });
      }
    } catch (error) {
      // One file failed — put the ones already moved back so the dealer can simply resubmit
      await moveBackToTmp(sftp, verified);
      throw error;
    }
    return verified;
  });
};

// Moves verified attachments ({ key, tmp_key }) back to their original tmp/ path
const moveBackToTmp = async (sftp, attachments) => {
  for (const { key, tmp_key } of attachments) {
    try {
      await sftp.rename(remotePath(key), remotePath(tmp_key));
    } catch (error) {
      logger.error(`Failed to move attachment ${key} back to tmp/: ${error.message}`);
    }
  }
};

// Best-effort undo of verifyUploadedAttachments when the RMA save fails afterwards:
// the files go back to their tmp/ keys, so a resubmit with the same keys works, and if
// the dealer gives up the tmp/ cleanup job removes them.
export const releaseAttachments = async (attachments = []) => {
  if (!attachments.length) return;
  try {
    await withSftp((sftp) => moveBackToTmp(sftp, attachments));
  } catch (error) {
    logger.error(`Failed to release attachments (${attachments.map((a) => a.key).join(", ")}): ${error.message}`);
  }
};
