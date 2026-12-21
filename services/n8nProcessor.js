const axios = require("axios");
const db = require("../db");
const { addHsCodes } = require("./hsMatch");
const { stopN8nRun } = require("./n8nStop");

const CONCURRENCY = 1;

const queue = [];
const inFlight = new Map();
let active = 0;

// File types the Django extractor can read
const SUPPORTED = [
  "pdf", "xlsx", "xlsm", "xls", "csv", "eml",
  "png", "jpg", "jpeg", "tif", "tiff", "bmp", "gif", "webp",
];
const IMAGES = ["png", "jpg", "jpeg", "tif", "tiff", "bmp", "gif", "webp"];

function getExt(att) {
  const name = att.filename || "";
  if (name.includes(".")) return name.split(".").pop().toLowerCase();
  if (att.contentType?.includes("pdf")) return "pdf";
  if (att.contentType === "message/rfc822") return "eml";
  return "";
}

function shouldSend(att) {
  const ext = getExt(att);
  if (!SUPPORTED.includes(ext)) return false;
  // skip small signature logos
  if (IMAGES.includes(ext) && (att.content?.length || 0) < 30000) return false;
  return true;
}

function toBase64(content) {
  if (Buffer.isBuffer(content)) return content.toString("base64");
  if (content && content.type === "Buffer" && Array.isArray(content.data)) {
    return Buffer.from(content.data).toString("base64");
  }
  if (typeof content === "string") return content;
  return "";
}

async function run(id, { force = false, signal } = {}) {
  const email = db.getEmailById(id);
  if (!email) return null;

  // if (email.n8n_status === "done" && !force) return email.n8n_response;

  const all = email.attachments || [];
  const files = all.filter((att) => {
    const isTinyImage = IMAGES.includes(getExt(att)) && (att.content?.length || 0) < 30000;
    return !isTinyImage && att.content;
  });

  console.log(`[n8n] DB has ${all.length} file(s):`, all.map((a) => a.filename).join(" | "));
  console.log(`[n8n] SENDING ${files.length} file(s):`, files.map((a) => a.filename).join(" | "));

  if (files.length === 0) {
    db.updateEmail(id, { n8n_status: "skipped", n8n_error: "NO_PDF" });
    const err = new Error("No readable attachments to process");
    err.code = "NO_PDF"; // index.js checks this code
    throw err;
  }

  db.updateEmail(id, { n8n_status: "processing", n8n_error: null });

  const payload = {
    id: email.id,
    message_key: email.message_key,
    sender: email.sender,
    subject: email.subject,
    received_date: email.received_date,
    body: email.body || "",
    attachments: files.map((att, i) => ({
      filename: att.filename || `attachment-${i}.${getExt(att)}`,
      contentType: att.contentType,
      content_base64: toBase64(att.content),
    })),
  };
  const sentAt = Date.now();

  try {
    console.log(
      `[n8n] processing email ${id} "${email.subject}" with ${files.length} file(s): ` +
      payload.attachments.map((a) => a.filename).join(", "),
    );
    const resp = await axios.post(process.env.N8N_WEBHOOK_URL, payload, {
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 300000,
      signal,
    });

    // n8n data ku HS code fill pannum (Django down na original data thaan varum)
    const data = await addHsCodes(resp.data);

    db.updateEmail(id, {
      n8n_status: "done",
      n8n_response: data,
      n8n_error: null,
    });
    console.log(`[n8n] done for email ${id}`);
    return data;
  } catch (err) {
    if (axios.isCancel(err)) {
      stopN8nRun(sentAt);
      db.updateEmail(id, { n8n_status: "pending", n8n_error: null });
      console.log(`[n8n] cancelled for email ${id}`);
      throw err;
    }
    db.updateEmail(id, {
      n8n_status: "failed",
      n8n_error: err.response?.data || err.message,
    });
    throw err;
  }
}

function processEmail(id, opts = {}) {
  if (inFlight.has(id)) return inFlight.get(id);
  const p = run(id, opts).finally(() => inFlight.delete(id));
  inFlight.set(id, p);
  return p;
}

function drain() {
  while (active < CONCURRENCY && queue.length > 0) {
    const id = queue.shift();
    active++;
    processEmail(id)
      .catch((err) =>
        console.error(`[n8n] background processing failed for ${id}:`, err.code || err.message),
      )
      .finally(() => {
        active--;
        drain();
      });
  }
}

function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);

  const time = (qid) => {
    const e = db.getEmailById(qid);
    return (e && new Date(e.received_date).getTime()) || 0;
  };
  queue.sort((a, b) => time(a) - time(b));

  drain();
}

module.exports = { enqueue, processEmail };