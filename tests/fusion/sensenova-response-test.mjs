// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = process.env.FUSION_UPSTREAM ?? fileURLToPath(
  new URL("../../development/upstreams/omniroute/.claude/worktrees/loadout-phase11-v52/", import.meta.url)
);
const moduleUrl = pathToFileURL(path.join(source, "src/lib/streamingCredentialTransform.ts"));
const { createCredentialSseTransform } = await import(moduleUrl.href);

const responseId = "34b5bc35acf84d12875d98a40ef4512e";
const usage = { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204 };

function makeSenseNovaSse(text, reasoning = [], requestIdField = "request_id") {
  const event = (delta, finish_reason = null, completionUsage = null) => {
    const frame = {
      id: responseId,
      model: "deepseek-flash",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason }],
      service_tier: "default",
      [requestIdField]: responseId,
      ...(completionUsage ? { usage: completionUsage } : {}),
    };
    return "data: " + JSON.stringify(frame) + "\n\n";
  };
  return event({ role: "assistant", content: "" }) +
    reasoning.map(part => event({ role: "assistant", content: "", reasoning_content: part })).join("") +
    text.map(content => event({ role: "assistant", content })).join("") +
    event({ role: "assistant", content: "" }, "stop", usage) +
    "data: [DONE]\n\n";
}

async function redactStream(raw) {
  const bytes = Buffer.from(raw);
  let offset = 0;
  const input = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      // Intentionally split both JSON frames and UTF-8 characters on transport boundaries.
      controller.enqueue(bytes.subarray(offset, offset + 29));
      offset += 29;
    },
  });
  const output = await new Response(input.pipeThrough(createCredentialSseTransform())).text();
  const frames = output.split("\n").filter(line => line.startsWith("data:") &&
    line.slice(5).trim() !== "[DONE]").map(line => JSON.parse(line.slice(5)));
  return {
    frames,
    text: frames.flatMap(frame => frame.choices ?? [])
      .map(choice => choice.delta?.content ?? "").join(""),
    reasoning: frames.flatMap(frame => frame.choices ?? [])
      .map(choice => choice.delta?.reasoning_content ?? "").join(""),
    output,
  };
}

test("SenseNova request IDs remain metadata during streaming credential redaction", async () => {
  const expected = Array.from({ length: 53 }, (_, index) =>
    index % 2 === 0 ? "你好，可以查看项目。" : " 我能帮你读写代码。\n");
  const reasoning = ["用户", "在询问", "我可以提供什么帮助。"];
  const { text, reasoning: thinking, frames, output } = await redactStream(
    makeSenseNovaSse(expected, reasoning)
  );
  assert.equal(text, expected.join(""));
  assert.equal(thinking, reasoning.join(""));
  assert.ok(frames.some(frame => frame.request_id === responseId));
  assert.ok(frames.every(frame => frame.request_id === undefined || frame.request_id === responseId));
  assert.ok(frames.some(frame => frame.choices?.[0]?.finish_reason === "stop"));
  assert.deepEqual(frames.find(frame => frame.usage)?.usage, usage);
  assert.match(output, /data: \[DONE\]/);
});

test("credential redaction still masks a secret split across frames", async () => {
  const fakeSecret = "sk-proj-" + "Z".repeat(48);
  const { text, frames } = await redactStream(makeSenseNovaSse(
    ["文字前 ", fakeSecret.slice(0, 19), fakeSecret.slice(19), " 文字后"],
    [],
    "requestId"
  ));
  assert.equal(text, "文字前 [REDACTED:openai] 文字后");
  assert.ok(frames.every(frame => frame.requestId === undefined || frame.requestId === responseId));
});
