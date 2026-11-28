import { readFileSync } from "fs";
import SftpClient from "ssh2-sftp-client";
import { env } from "./env.js";

// Key read once at startup — a missing/unreadable key fails fast instead of on the first upload.
// Without a key, log in with SFTP_PASSWORD.
const auth = env.SFTP_PRIVATE_KEY_PATH
  ? { privateKey: readFileSync(env.SFTP_PRIVATE_KEY_PATH) }
  : { password: env.SFTP_PASSWORD };

// Opens an SFTP connection, runs fn(sftp), and always closes it.
// One short-lived connection per request keeps things simple and survives server restarts.
export const withSftp = async (fn) => {
  const sftp = new SftpClient();
  await sftp.connect({
    host: env.SFTP_HOST,
    port: env.SFTP_PORT,
    username: env.SFTP_USER,
    ...auth,
    readyTimeout: 10000,
  });
  try {
    return await fn(sftp);
  } finally {
    await sftp.end().catch(() => {});
  }
};

// Absolute path on the file server for a storage key like "rma-attachments/<dealer>/<uuid>.jpg"
export const remotePath = (key) => `${env.SFTP_BASE_DIR}/${key}`;
