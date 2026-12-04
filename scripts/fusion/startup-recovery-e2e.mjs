// SPDX-License-Identifier: Apache-2.0
// Run with the released 1.1.0 ZIP and a new ZIP of the same edition.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractZip, readPack } from "../../fusion/updater.mjs";

const entry = fileURLToPath(import.meta.url);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const listen = async (server, port = 0) => {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const close = async (server) => {
  if (server.listening) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};
const fetchOptions = () => ({ signal: AbortSignal.timeout(10000) });
async function verifyClientRequest(port, key) {
  assert(key, "Fixture client must keep its original key");
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    ...fetchOptions(), method: "POST",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ model: "recovery-fixture-pool", messages: [{ role: "user", content: "fixture" }] }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body.error ?? response.status));
  assert.equal(body.choices[0].message.content, "local fixture");
}

async function fixture() {
  const [, , , pkg, dir, action, argument] = process.argv;
  const { Instance, keytar } = await import(pathToFileURL(path.join(pkg, "tools/runtime.mjs")));
  if (action === "fresh") {
    const { prepareDesktop } = await import(pathToFileURL(path.join(pkg, "tools/desktop.mjs")));
    const { instance, target } = await prepareDesktop();
    try {
      assert.equal((await instance.status()).workbuddy, undefined);
      assert.equal((await fetch(target.url, fetchOptions())).status, 200);
      assert.equal((await instance.admin("/api/providers")).connections.length, 0);
    } finally {
      assert.equal(await instance.cleanup(), 0);
    }
    const connector = await Instance.create(path.join(path.dirname(instance.dir), "fresh-connector"), undefined, {
      network: "loopback-only",
      port: 0,
      workbuddy: {
        authPath: path.join(instance.dir, "synthetic-session.json"),
        exe: path.join(instance.dir, "unused.exe"),
        accountHash: "2".repeat(64),
        clientVersion: "1.0.0",
        cliVersion: "1.0.0",
      },
    });
    try {
      const running = await connector.start();
      assert.equal(running.workbuddy?.status, "ready");
      assert(running.workbuddy.port > 0 && running.workbuddy.port !== running.port);
      assert.equal(new Instance(connector.dir).meta.config.workbuddy.port, undefined);
    } finally {
      assert.equal(await connector.cleanup(), 0);
    }
    return { firstStart: true };
  }
  if (action === "seed") {
    const { relayPort, mockUrl } = JSON.parse(argument);
    const instance = await Instance.create(dir, undefined, {
      network: "loopback-only",
      port: 0,
      workbuddy: {
        authPath: path.join(dir, "synthetic-session.json"),
        exe: path.join(dir, "unused.exe"),
        accountHash: "1".repeat(64),
        clientVersion: "1.0.0",
        cliVersion: "1.0.0",
        port: relayPort,
      },
    });
    const running = await instance.start();
    const bridge = (await instance.secrets()).bridge;
    const workbuddy = await instance.addProvider("workbuddy", `http://127.0.0.1:${relayPort}/v1`, [{ alias: "main", key: bridge }]);
    const other = await instance.addProvider("recovery-fixture", mockUrl, [{ alias: "main", key: "local-mock-only" }]);
    const combo = await instance.admin("/api/combos", "POST", {
      name: "recovery-fixture-pool", strategy: "priority",
      models: [{ kind: "model", provider: other.provider, model: "recovery-model", connectionId: other.connections[0] }],
    });
    const created = await instance.admin("/api/loadout/rpc", "POST", {
      method: "client.create", params: { name: "recovery-fixture-client" },
    });
    const { client, key } = created.result;
    // The synthetic client keeps the same key across test processes, independently of the database.
    await keytar.setPassword(instance.meta.bootstrap, "fixture-client-key", key);
    await verifyClientRequest(running.port, key);
    await instance.stop();
    return { gateway: running.port, id: instance.meta.id, workbuddy, other, comboId: combo.id, clientId: client.id };
  }
  const instance = new Instance(dir);
  if (action === "blocked") {
    await assert.rejects(instance.start(), { message: "START_FAILED_SEE_STATUS" });
    assert.equal((await instance.status()).status, "stopped");
    return { blocked: true };
  }
  if (action === "cleanup") return { credentials: await instance.cleanup() };

  const before = JSON.parse(argument);
  const verify = async (running, relayPort) => {
    assert.equal(running.status, "ready");
    assert.equal(running.port, before.gateway);
    assert.equal(instance.meta.id, before.id);
    const { nodes } = await instance.admin("/api/provider-nodes");
    const { connections } = await instance.admin("/api/providers");
    assert.deepEqual(connections.map(({ id }) => id).sort(), [...before.workbuddy.connections, ...before.other.connections].sort());
    const address = `http://127.0.0.1:${relayPort}/v1`;
    assert.equal(nodes.find(({ id }) => id === before.workbuddy.provider)?.baseUrl, address);
    const workbuddyAccount = connections.find(({ id }) => id === before.workbuddy.connections[0]);
    assert.equal(workbuddyAccount.providerSpecificData.baseUrl, address);
    assert.equal(workbuddyAccount.isActive, true);
    const { combos } = await instance.admin("/api/combos");
    assert.equal(combos.find(({ id }) => id === before.comboId)?.models[0].connectionId, before.other.connections[0]);
    const { keys } = await instance.admin("/api/keys");
    assert.equal(keys.find(({ id }) => id === before.clientId)?.name, "recovery-fixture-client");
    await verifyClientRequest(before.gateway, await keytar.getPassword(instance.meta.bootstrap, "fixture-client-key"));
  };
  if (action === "upgraded") {
    const running = await instance.status();
    assert.equal(running.workbuddy?.status, "ready");
    assert.notEqual(running.workbuddy.port, instance.meta.config.workbuddy.port);
    await verify(running, running.workbuddy.port);
    const response = await fetch(`http://127.0.0.1:${running.workbuddy.port}/v1/models`, {
      ...fetchOptions(), headers: { authorization: "Bearer " + (await instance.secrets()).bridge },
    });
    assert.equal(response.status, 200);
    return { verified: true };
  }
  if (action === "degraded") {
    await instance.stop();
    const original = await instance.secrets();
    const withoutBridge = { ...original };
    delete withoutBridge.bridge;
    try {
      await keytar.setPassword(instance.meta.bootstrap, "runtime", JSON.stringify(withoutBridge));
      const degraded = new Instance(dir);
      const running = await degraded.start();
      assert.equal(running.workbuddy?.status, "unavailable");
      await verify(running, 0);
      const scan = await instance.admin("/api/loadout/rpc", "POST", { method: "discovery.scan" });
      assert.equal(scan.result.find(({ kind }) => kind === "workbuddy")?.relay_unavailable, true);
    } finally {
      await new Instance(dir).stop();
      await keytar.setPassword(instance.meta.bootstrap, "runtime", JSON.stringify(original));
    }
    const recovered = await new Instance(dir).start();
    assert.equal(recovered.workbuddy?.status, "ready");
    await verify(recovered, recovered.workbuddy.port);
    return { degradedAndRecovered: true };
  }
  throw Error("Unknown fixture action");
}

async function e2e() {
  const [oldZip, newZip] = process.argv.slice(2).map((file) => fs.realpathSync(file));
  assert(oldZip && newZip, "Pass the old and new full ZIP paths");
  const area = fs.realpathSync(path.dirname(newZip));
  const root = fs.mkdtempSync(path.join(area, "startup-recovery-e2e-"));
  const oldPkg = path.join(root, "existing", "Loadout install");
  const newPkg = path.join(root, "new", "Loadout");
  let dir = path.join(root, "existing", "loadout-fusion-isolated", "desktop-current");
  const home = path.join(root, "fixture-home");
  fs.mkdirSync(home);
  const env = { ...process.env, LOADOUT_USER_HOME: home, LOADOUT_USER_LOCALAPPDATA: home };
  const run = async (file, args, cwd) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
    const [code] = await once(child, "close");
    if (code !== 0) throw Error(err || out || `Command failed: ${file} (${code})`);
    return JSON.parse(out.trim().split("\n").at(-1));
  };
  const call = (pkg, op, value) => run(path.join(pkg, "node.exe"), [entry, "--fixture", pkg, dir, op, JSON.stringify(value)], root);
  let stray = 0;
  const held = http.createServer((_, response) => { stray++; response.writeHead(444).end(); });
  const mock = http.createServer(async (request, response) => {
    for await (const _ of request) { /* Drain the synthetic request before replying. */ }
    response.setHeader("content-type", "application/json");
    if (request.url.endsWith("/models")) response.end(JSON.stringify({ data: [{ id: "recovery-model" }] }));
    else response.end(JSON.stringify({
      id: "chatcmpl-recovery", object: "chat.completion", created: 1, model: "recovery-model",
      choices: [{ index: 0, message: { role: "assistant", content: "local fixture" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
    }));
  });
  let passed = false;
  try {
    fs.mkdirSync(path.dirname(oldPkg), { recursive: true });
    fs.mkdirSync(path.dirname(newPkg), { recursive: true });
    await extractZip(oldZip, oldPkg);
    await extractZip(newZip, newPkg);
    const old = read(path.join(oldPkg, "fusion-manifest.json"));
    const next = read(path.join(newPkg, "fusion-manifest.json"));
    assert.equal(old.productVersion, "1.1.0");
    const packVersion = readPack(newPkg)?.packVersion;
    assert.equal(Boolean(readPack(oldPkg)), Boolean(packVersion), "Use two ZIPs of the same edition");
    const instanceArg = packVersion ? [] : [path.join(root, "custom data", "loadout-fusion-isolated", "fixture")];
    if (instanceArg.length) [dir] = instanceArg;
    const port = await listen(held);
    await close(held);
    const mockPort = await listen(mock);
    const before = await call(oldPkg, "seed", { relayPort: port, mockUrl: `http://127.0.0.1:${mockPort}/v1` });
    await listen(held, port);
    assert((await call(oldPkg, "blocked")).blocked);
    console.log("PASS released 1.1.0 is unable to start while its saved connector port is occupied");
    const cmd = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
    const result = await run(cmd, ["/d", "/c", "Update-Loadout.cmd", oldPkg, ...instanceArg], newPkg);
    assert.deepEqual(result, { status: "installed", from: old.productVersion, to: next.productVersion });
    assert.equal(read(path.join(oldPkg, "fusion-manifest.json")).productVersion, next.productVersion);
    assert.equal(readPack(oldPkg)?.packVersion, packVersion);
    assert((await call(oldPkg, "upgraded", before)).verified);
    assert.equal(stray, 0);
    console.log("PASS offline command upgrades in place and retains gateway, accounts, pool, client and edition");
    assert((await call(oldPkg, "degraded", before)).degradedAndRecovered);
    assert.equal(stray, 0);
    console.log("PASS gateway, existing client and other provider work while WorkBuddy is unavailable, and the relay recovers");
    assert((await call(newPkg, "fresh")).firstStart);
    console.log("PASS fresh desktop startup and a new WorkBuddy configuration with no saved port");
    passed = true;
  } finally {
    try {
      if (fs.existsSync(path.join(dir, "instance.json"))) assert.equal((await call(oldPkg, "cleanup")).credentials, 0);
    } finally {
      await Promise.all([close(held), close(mock)]);
    }
    if (passed) {
      const absolute = fs.realpathSync(root);
      assert.equal(path.dirname(absolute), area);
      assert(path.basename(absolute).startsWith("startup-recovery-e2e-") && !fs.lstatSync(root).isSymbolicLink());
      fs.rmSync(absolute, { recursive: true, maxRetries: 8, retryDelay: 250 });
    } else {
      console.error("Fixture retained: " + root);
    }
  }
}

if (process.argv[2] === "--fixture") console.log(JSON.stringify(await fixture()));
else await e2e();
