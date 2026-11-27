import { PutObjectCommand, HeadObjectCommand, CopyObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import logger from "../../config/logger.js";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "crypto";
import s3 from "../../config/s3.js";
import { env } from "../../config/env.js";

export const MAX_UPLOAD_SIZE = 10 * 1024 * 1024;

// Uploads land in tmp/ first; an S3 lifecycle rule expires tmp/ after 1 day.
// Only files attached to a created RMA get copied out to rma-attachments/,
// so uploads abandoned by a reload or removed before submit clean themselves up.
const TMP_PREFIX = "tmp/";
const tmpFolder = (dealerId) => `${TMP_PREFIX}rma-attachments/${dealerId}/`;

// RMA attachments are evidence photos/videos/PDFs of the defective product —
// matches the frontend's <input accept="image/*,.pdf,.mp4,.mov">. Enforced
// server-side too: an unrestricted content_type on a public-bucket presigned
// PUT lets a caller upload e.g. text/html and get back a public URL serving
// attacker-controlled HTML/JS from the bucket's own origin (stored XSS).
const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "application/pdf",
  "video/mp4",
  "video/quicktime",
  "audio/webm", // voice note (Chrome/Firefox MediaRecorder)
  "audio/mp4", // voice note (Safari MediaRecorder)
]);

const sanitizeFileName = (fileName) => {
  const baseName = fileName.split(/[\\/]/).pop() || "upload";
  return baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
};
//-----------------------////////////////////////////// Main function (create presign upload)
export const createPresignedUpload = async (dealerId, fileName, contentType, fileSize) => {
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    const error = new Error(`Unsupported file type: ${contentType}. Allowed: images, PDF, MP4/MOV video, and WebM/MP4 audio notes.`);
    error.statusCode = 400;
    throw error;
  }
  const safeFileName = sanitizeFileName(fileName);
  const key = `${tmpFolder(dealerId)}${randomUUID()}-${safeFileName}`;
  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: key,
    ContentType: contentType,
    // Signed into the URL: S3 rejects an upload whose size differs from what was
    // declared (and checked against MAX_UPLOAD_SIZE), so oversize files never land.
    ...(fileSize ? { ContentLength: fileSize } : {}),
  });
  const upload_url = await getSignedUrl(s3, command, { expiresIn: 300 });
  const file_url = `${env.S3_PUBLIC_URL}/${key}`;
  return { upload_url, file_url, key };
};
//--------------------////////////////////////////////////

/////////////// Function to check the key
// Verifies attachments the client says it uploaded, before they're saved on an RMA.
// Client sends { file_name, key, kind } — never a file_url; we build that ourselves.

export const verifyUploadedAttachments = async (dealerId, attachments = []) => {
  const prefix = tmpFolder(dealerId);

  return Promise.all(
    attachments.map(async ({ file_name, key, kind }) => {
      if (typeof key !== "string" || !key.startsWith(prefix) || key.includes("..")) {
        const error = new Error(`Invalid attachment key for file ${file_name}`);
        error.statusCode = 400;
        throw error;
      }

      // Step 2: HeadObject check goes here
      // Ask S3 whether the object really exists — the upload may have failed

      let head;
      try {
        head = await s3.send(new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
      } catch (err) {
        if (err.name == "NotFound" || err.$metadata?.httpStatusCode == 404) {
          const error = new Error(`${file_name} was not uploaded - Please upload it again`);
          error.statusCode = 400;
          throw error;
        }
        throw err; // s3 down, bad credentials -> real 500, not the user's fault
      }

      // Presigned PUT doesn't enforce size, so check what actually landed
      if (head.ContentLength > MAX_UPLOAD_SIZE) {
        const error = new Error(`${file_name} is larger than 10 MB`);
        error.statusCode = 400;
        throw error;
      }

      // Move out of tmp/ so the lifecycle rule doesn't expire it:
      // tmp/rma-attachments/... -> rma-attachments/...
      // No URL-encoding needed for CopySource — sanitizeFileName limits keys to [a-zA-Z0-9._-/]
      const finalKey = key.slice(TMP_PREFIX.length);
      await s3.send(
        new CopyObjectCommand({
          Bucket: env.S3_BUCKET,
          CopySource: `${env.S3_BUCKET}/${key}`,
          Key: finalKey,
        }),
      );

      return {
        file_name,
        kind: kind === "audio" ? "audio" : "file",
        file_url: `${env.S3_PUBLIC_URL}/${finalKey}`,
        key: finalKey,
      };
    }),
  );
};

// Best-effort removal of attachment copies that ended up not belonging to any RMA
// (e.g. the RMA insert failed after the files were moved out of tmp/).
export const deleteAttachmentObjects = async (keys = []) => {
  if (!keys.length) return;
  try {
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: env.S3_BUCKET,
        Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  } catch (error) {
    logger.error(`Failed to clean up orphaned attachments (${keys.join(", ")}): ${error.message}`);
  }
};
