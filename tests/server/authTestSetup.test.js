const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

for (const existingSecret of [undefined, "existing-value"]) {
  test(`server test harness uses an ephemeral signing key with ${existingSecret ? "an existing" : "no"} environment key`, () => {
    const env = { ...process.env };
    if (existingSecret) env.AUTH_TOKEN_SECRET = existingSecret;
    else delete env.AUTH_TOKEN_SECRET;

    const result = spawnSync(process.execPath, ["-e", `
      const assert = require("node:assert/strict");
      const previous = process.env.AUTH_TOKEN_SECRET;
      require(${JSON.stringify(require.resolve("./helpers"))});
      assert.match(process.env.AUTH_TOKEN_SECRET, /^[a-f0-9]{64}$/);
      assert.notEqual(process.env.AUTH_TOKEN_SECRET, previous);
    `], { env, encoding: "utf8" });

    assert.equal(result.status, 0, result.stderr);
  });
}
