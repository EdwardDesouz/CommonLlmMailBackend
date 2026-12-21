const axios = require("axios");

async function stopN8nRun(sentAt) {
  const base = process.env.N8N_BASE_URL;
  const key = process.env.N8N_API_KEY;
  const workflowId = process.env.N8N_WORKFLOW_ID;
  if (!base || !key || !workflowId) {
    console.log("[n8nStop] skipped: N8N_BASE_URL / N8N_API_KEY / N8N_WORKFLOW_ID not set");
    return;
  }

  const headers = { "X-N8N-API-KEY": key };
  try {
    // n8n needs a moment to register the run before it shows in the list
    await new Promise((r) => setTimeout(r, 1000));

    const list = await axios.get(`${base}/api/v1/executions`, {
      headers,
      params: { workflowId, limit: 20 },
      timeout: 10000,
    });

    const candidates = (list.data?.data || [])
      .filter((e) => e.status === "running" || (!e.finished && !e.stoppedAt))
      .filter((e) => new Date(e.startedAt).getTime() >= sentAt - 5000)
      .sort(
        (a, b) =>
          Math.abs(new Date(a.startedAt).getTime() - sentAt) -
          Math.abs(new Date(b.startedAt).getTime() - sentAt),
      );

    if (candidates.length === 0) {
      console.log("[n8nStop] no running execution found to stop");
      return;
    }

    const target = candidates[0];
    await axios.post(`${base}/api/v1/executions/${target.id}/stop`, null, {
      headers,
      timeout: 10000,
    });
    console.log(`[n8nStop] stopped n8n execution ${target.id}`);
  } catch (err) {
    console.error("[n8nStop] failed:", err.code, err.response?.status, err.message);
  }
}

module.exports = { stopN8nRun };