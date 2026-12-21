const axios = require("axios");

// segregated_items evlo irukku nu count pannum (entha depth la irundhaalum)
function countItems(node) {
  if (Array.isArray(node)) return node.reduce((s, n) => s + countItems(n), 0);
  if (node && typeof node === "object") {
    return Object.entries(node).reduce(
      (s, [k, v]) =>
        s + (k === "segregated_items" && Array.isArray(v) ? v.length : countItems(v)),
      0,
    );
  }
  return 0;
}

async function addHsCodes(data) {
  const url = process.env.HS_MATCH_URL;
  console.log("[hsMatch] called | url =", url, "| type =", typeof data);

  if (!url || data === null || typeof data !== "object") {
    console.log("[hsMatch] skipped (no url or data is not an object)");
    return data;
  }

  console.log("[hsMatch] segregated_items found =", countItems(data));

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await axios.post(url, data, { timeout: 120000 });
      console.log("[hsMatch] Django replied | status =", res.status, "| attempt", attempt);
      return res.data;
    } catch (err) {
      console.error(`[hsMatch] attempt ${attempt} failed:`, err.code, err.message);
    }
  }
  // both attempts failed: return the original n8n data
  return data;
}

module.exports = { addHsCodes };