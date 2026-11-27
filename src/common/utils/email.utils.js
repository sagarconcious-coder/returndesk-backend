import nodemailer from "nodemailer";

// Hostinger mailbox (aeidth.com email). Uses the mailbox's own password — not a Google app password.
const transporter = nodemailer.createTransport({
  host: "smtp.hostinger.com",
  port: 465,
  secure: true, // SSL on port 465
  auth: {
    user: process.env.GMAIL_USER,
    pass: (process.env.GMAIL_APP_PASSWORD || "").trim(),
  },
});

export const sendOtpEmail = async (email, otp) => {
  const res = await transporter.sendMail({
    from: process.env.GMAIL_USER,
    to: email,
    subject: "Dealer Registration OTP",
    html: `<p>Your OTP is <strong>${otp}</strong>!</p>`,
  });
  return res;
};

// Escapes text placed into email HTML (names, admin-entered reasons)
const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

//////////////////////// Tell a dealer their registration was approved / rejected
export const sendDealerStatusEmail = async (email, { name, approved, reason }) => {
  const greeting = `<p>Hello ${escapeHtml(name || "there")},</p>`;
  const body = approved
    ? "<p>Your AEIDTH dealer account has been <strong>approved</strong>. You can now log in and raise RMA requests.</p>"
    : `<p>Your AEIDTH dealer account has been <strong>rejected</strong>.</p>${
        reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ""
      }<p>Please contact AEIDTH support if you think this is a mistake.</p>`;
  return transporter.sendMail({
    from: process.env.GMAIL_USER,
    to: email,
    subject: approved ? "Your dealer account is approved" : "Your dealer account was not approved",
    html: greeting + body,
  });
};

//////////////////////// Send OTP for password reset
export const sendPasswordResetOtpEmail = async (email, otp) => {
  const res = await transporter.sendMail({
    from: process.env.GMAIL_USER,
    to: email,
    subject: "Password Reset OTP",
    html: `<p> Your password reset OTP is <strong>${otp}</strong>. It expires in 10 minutes</p>`,
  });
  return res;
};
