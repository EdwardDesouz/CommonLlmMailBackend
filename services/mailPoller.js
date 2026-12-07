const imaps = require("imap-simple");
const { simpleParser } = require("mailparser");
const { MAILBOXES } = require("../mailboxes");
const db = require("../db");

const BATCH = 5;
const FALLBACK_MS = 15000;
const TIMEOUT_MS = 60000;

function limit(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("IMAP timeout")), TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function toRecord(mailbox, item) {
  const raw = item.parts.find((p) => p.which === "")?.body;
  if (!raw) throw new Error("Empty message body returned by IMAP");
  const p = await simpleParser(raw);
  const attachments = (p.attachments || []).map((a) => ({
    filename: a.filename,
    contentType: a.contentType,
    content: a.content,
  }));
  return {
    uid: item.attributes.uid,
    subject: p.subject || "(no subject)",
    sender: p.from?.value?.[0]?.address || "Unknown sender",
    received_date: p.date || new Date(),
    body: p.text || p.html || "",
    attachments,
    attachment_count: attachments.length,
    module_type: mailbox.defaultModuleType,
    module_type_needs_confirmation: mailbox.mode !== "fixed",
    allowed_modules: mailbox.allowedModules,
    mailbox_id: mailbox.id,
    status: "unread",
  };
}

async function syncOnce(mailbox, c) {
  const list = await limit(
    c.search(["ALL"], { bodies: ["HEADER.FIELDS (SUBJECT)"], markSeen: false }),
  );
  const allUids = list.map((m) => m.attributes.uid);
  console.log(
    `Mailbox ${mailbox.id} (${mailbox.user}): ${allUids.length} mails in Inbox`,
  );

  // remove mails that left the Inbox
  db.syncMailboxEmails(mailbox.id, allUids, []);

  const known = db.getUidsByMailbox(mailbox.id);
  const newUids = allUids.filter((u) => !known.has(u)).sort((a, b) => b - a);

  // newest first; each batch appears as soon as it is saved
  for (let i = 0; i < newUids.length; i += BATCH) {
    const slice = newUids.slice(i, i + BATCH);

    // FIX: IMAP needs ONE comma-separated UID set, not separate arguments
    const results = await limit(
      c.search([["UID", slice.join(",")]], {
        bodies: [""],
        markSeen: false,
      }),
    );

    console.log(
      `[${mailbox.id}] asked ${slice.length} UIDs [${slice}], got ${results.length}`,
    );

    const records = [];
    for (const item of results) {
      try {
        records.push(await toRecord(mailbox, item));
      } catch (e) {
        console.error(
          `[${mailbox.id}] Parse failed, UID ${item.attributes.uid}:`,
          e.message,
        );
      }
    }

    const { added } = db.syncMailboxEmails(mailbox.id, allUids, records);
    added.forEach((r) =>
      console.log(`Saved "${r.subject}" from ${mailbox.id}`),
    );
  }
}

function watchMailbox(mailbox) {
  let conn = null;
  let busy = false;
  let again = false;

  function drop(c) {
    if (conn !== c) return;
    conn = null;
    try {
      c.imap.destroy();
    } catch (_) {}
    setTimeout(start, 5000); // reconnect
  }

  async function sync() {
    if (!conn) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const c = conn;
    try {
      do {
        again = false;
        await syncOnce(mailbox, c);
      } while (again && conn === c);
    } catch (e) {
      console.error(`Sync ${mailbox.id}:`, e.message);
      drop(c);
    } finally {
      busy = false;
      if (conn && conn !== c) sync();
    }
  }

  async function start() {
    const { host, user, password, port, tls } = mailbox;
    let c;
    try {
      c = await imaps.connect({
        imap: {
          host,
          user,
          password,
          port,
          tls,
          keepalive: true,
          connTimeout: 15000,
          authTimeout: 10000,
        },
      });
      conn = c;
      c.on("error", (e) => console.error(`IMAP ${mailbox.id}:`, e.message));
      c.imap.on("close", () => drop(c));
      await limit(c.openBox("INBOX"));
      c.imap.on("mail", sync); // new mail
      c.imap.on("expunge", sync); // moved or deleted
      sync();
    } catch (e) {
      console.error(`Connect ${mailbox.id}:`, e.message);
      if (c) drop(c);
      else setTimeout(start, 5000);
    }
  }

  start();
  setInterval(sync, FALLBACK_MS); // safety net
}

function startMailSync() {
  MAILBOXES.forEach(watchMailbox);
}

module.exports = { startMailSync };