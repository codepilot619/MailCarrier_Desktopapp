const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CampaignHub,
  createPeerDeleteCampaign,
  campaignView,
  normalizeCampaignKind,
  CAMPAIGN_KINDS,
} = require("./lib/campaign");

test("peer-delete is a campaign kind and starts as a job thread", async () => {
  assert.equal(normalizeCampaignKind("peer-delete"), "peer-delete");
  assert.ok(CAMPAIGN_KINDS.includes("peer-delete"));
  const campaign = createPeerDeleteCampaign({
    accounts: [
      { envId: "chrome:A", envName: "Alpha", email: "a@gmail.com", senderName: "Ada", gmailIndex: 0 },
      { envId: "chrome:B", envName: "Beta", email: "b@gmail.com", senderName: "Bea", gmailIndex: 0 },
    ],
    useCustomWarmupIndex: true,
    warmupIndex: "hello",
  });
  assert.equal(campaign.kind, "peer-delete");
  assert.equal(campaign.warmupMarker, "(hello)");
  assert.equal(campaign.accounts.length, 2);
  const view = campaignView(campaign);
  assert.equal(view.kind, "peer-delete");
  assert.equal(view.total, 2);

  const deleted = [];
  const hub = new CampaignHub({
    getMorelogin: () => ({
      async ensureDebugPort(envId) {
        return `port-${envId}`;
      },
      async releaseProfile() {
        return true;
      },
    }),
    gmail: {
      async deleteWarmupThreads(request) {
        deleted.push(request.mailboxEmail);
        return { deleted: [{ subject: "x", email: "y" }], skipped: [], found: 1 };
      },
    },
    store: { data: { contacts: [], campaigns: {} }, save() {} },
    sleep: async () => true,
  });
  const started = hub.start(campaign);
  assert.equal(started.status, "running");
  await Promise.all(hub.list("peer-delete").map((runner) => runner.loopPromise));
  assert.deepEqual(deleted.sort(), ["a@gmail.com", "b@gmail.com"]);
  assert.equal(hub.view("peer-delete").status, "done");
  assert.equal(hub.view("peer-delete").sentTotal, 2);
});
