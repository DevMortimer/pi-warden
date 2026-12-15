import assert from "node:assert/strict";
import { test } from "node:test";
import { findSecrets, looksLikeSecretValue, maskSecrets, partitionSecrets, redact } from "../src/redact.js";

test("placeholders, plain numbers, and code identifiers are not credentials; a real-shaped key still is", () => {
  // Three outputs from real sessions that each earned a false credential notice.
  const samples: Array<[string, string]> = [
    ["sed output of a redacted env file", "DATABASE_URL=<redacted>\nTYPESAFE_API_KEY=<redacted>\nGITHUB_TOKEN=<redacted>"],
    ["JSON token counts", '{"model": "jev-latest", "promptTokens": 14350, "cacheReadTokens": 19415506, "cacheWriteTokens": 797330}'],
    ["grep of source lines that handle secrets", [
      "src/extension.ts:1359:    const secretValues = output.secretIds ?? (output.secret && output.secretId !== undefined ? [output.secretId] : []);",
      "src/extension.ts:1361:    const unseenSecrets = secretValues.filter((id) => !secretsSeen.has(id));",
      "src/load.ts:151:  const secrets = findSecrets(body);",
      "src/redact.ts:141:export function secretIds(secrets: readonly string[]): string[] {",
      "tests/violation.test.ts:281:  const secret: Violation = {",
      "src/output.ts:242:    secret: secretBlocks.length > 0,",
    ].join("\n")],
  ];
  for (const [name, text] of samples) assert.deepEqual(findSecrets(text), [], name);
  // Every placeholder form: an angle bracket, a run of stars, an ellipsis, REDACTED in any case, a run of x.
  for (const form of ["<redacted>", "<...>", "<sk-live-token>", "***", "************", "…", "...", "REDACTED", "ReDaCtEd", "xxxx", "XXXXXXXX"]) {
    assert.deepEqual(findSecrets(`API_KEY=${form}`), [], form);
  }
  // Plain numbers, with `_` or `,` separators allowed.
  for (const text of ["API_KEY=19415506", "API_KEY=797330_123", "Authorization: Bearer 19,415,506"]) {
    assert.deepEqual(findSecrets(text), [], text);
  }
  // A key name with no value, or with an identifier or expression in code as its value.
  for (const text of [
    "secretValues secretIds unseenSecrets findSecrets(text)",
    "const unseenSecrets = secretValues.filter((id) => !secretsSeen.has(id));",
    "const secrets = findSecrets(body);",
    "verdict.secretIds = secretIds(real);",
    "const secretId = output.secretIds;",
    "const secret: Violation = { id: \"x\" };",
  ]) {
    assert.deepEqual(findSecrets(text), [], text);
  }
  // A real-shaped 40-character mixed key after API_KEY= is still found, exactly once.
  const key = ["k7Rm2Qx9Lp4Ns8Vt1Wd6", "Yc3Zb5Hf7Jg0Pk2Mn5Qz"].join(""); // split so repository secret scanners do not read a fixture as a live key
  assert.equal(key.length, 40);
  assert.deepEqual(findSecrets(`API_KEY=${key}`), [key]);
  assert.ok(looksLikeSecretValue(key));
  // A bracket inside a password is a password, not code: the value is still found.
  for (const text of ["DB_PASSWORD=Tr0ub(4dor)&3xK9", "API_KEY=abc[123]DEFghi789", "password: s3cr3t{Qz}Lk8m"]) {
    assert.ok(findSecrets(text).length >= 1, text);
  }
});

// Real-shaped pieces, each split so repository secret scanners do not read a fixture as a live key.
const accessKey = ["AKIA3M7QZ2", "PRT9LVXW8Y"].join("");
const signature = ["9c4e1a7b2f8d3e6a0b5c9d2e7f1a4b8c", "3d6e0f2a5b9c1d4e7f8a2b6c0d3e5f91"].join("");
const opaque = ["Qx7Lm2Rt9Vk4", "Np8Wd3Hz6Jc1"].join("");

/** Found, but announced and masked as nothing: every value is a stand-in, and the text comes back unchanged. */
function assertSignedUrl(name: string, text: string): void {
  const found = findSecrets(text);
  assert.ok(found.length > 0, `${name}: the URL carries credential-shaped values`);
  assert.deepEqual(partitionSecrets(found, text).real, [], `${name}: no notice`);
  assert.deepEqual(maskSecrets(text), { text, masked: 0 }, `${name}: no masking`);
}

test("an S3 presigned URL is not a credential", () => {
  assertSignedUrl("s3", `"url": "https://uploads.s3.us-east-1.amazonaws.com/team/a1/shot.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${accessKey}%2F20260924%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20260924T101010Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=${signature}"`);
});

test("a GCS signed URL is not a credential", () => {
  assertSignedUrl("gcs", `https://storage.googleapis.com/assets-7f3/doc.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=uploader%40proj-4821.iam.gserviceaccount.com%2F20260924%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Date=20260924T101010Z&X-Goog-Expires=900&X-Goog-SignedHeaders=host&X-Goog-Signature=${signature}`);
});

test("a storage token= URL with an expiry is not a credential", () => {
  assertSignedUrl("token", `![image](https://objects.storagehost.net/v1/files/report.pdf?se=2026-09-24T12%3A00%3A00Z&token=${opaque})`);
});

test("a bare token= outside a signed URL still counts, and so does a signed-URL value that also appears on its own", () => {
  const bare = `token=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(bare), bare).real, [opaque]);
  assert.deepEqual(maskSecrets(bare), { text: "token=[redacted]", masked: 1 });
  // No expiry parameter: not a signed URL.
  const unsigned = `https://objects.storagehost.net/v1/files/report.pdf?token=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(unsigned), unsigned).real, [opaque]);
  const reused = `https://objects.storagehost.net/f.pdf?Expires=1790000000&token=${opaque}\nAPI_TOKEN=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(reused), reused).real, [opaque]);
  // Redaction before anything leaves the machine is unchanged.
  assert.ok(!redact(`https://objects.storagehost.net/f.pdf?se=2026-09-24&token=${opaque}`).includes(opaque));
});

test("a credential value containing & is redacted whole; & as a separator still ends the value", () => {
  const password = ["Tr0ub4dor", "&3xK9"].join("");
  const line = `DB_PASSWORD=${password}`;
  assert.equal(redact(line), "DB_PASSWORD=[redacted]");
  assert.deepEqual(findSecrets(line), [password]);
  assert.deepEqual(maskSecrets(line), { text: "DB_PASSWORD=[redacted]", masked: 1 });
  // A URL query: only the token is redacted, the next parameter stays.
  const token = ["abc123", "def456"].join("");
  const query = `https://x.test/cb?token=${token}&next=/home`;
  assert.equal(redact(query), "https://x.test/cb?token=[redacted]&next=/home");
  assert.deepEqual(findSecrets(query), [token]);
  assert.equal(maskSecrets(query).text, "https://x.test/cb?token=[redacted]&next=/home");
  // A shell `&&` after the value is kept.
  const key = ["k7Rm2Qx9", "Lp4Ns8Vt"].join("");
  const chained = `API_KEY=${key} && npm test`;
  assert.equal(redact(chained), "API_KEY=[redacted] && npm test");
  assert.deepEqual(findSecrets(chained), [key]);
  assert.equal(maskSecrets(chained).text, "API_KEY=[redacted] && npm test");
  const tight = `API_KEY=${key}&&npm test`;
  assert.equal(redact(tight), "API_KEY=[redacted]&&npm test");
  assert.equal(maskSecrets(tight).text, "API_KEY=[redacted]&&npm test");
});

test("an S3 presigned URL made with temporary credentials is not a credential", () => {
  const sessionToken = ["IQoJb3JpZ2luX2VjEJr%2F%2F%2F%2F%2FwEaCXVzLWVhc3QtMSJHMEUCIQDx7Kp2Rm9", "Lq4Tz8Wn3Vb6Hd1Jc5Ys0GaKu2Re7Nt4Mx9Lp3Vz8Hq1Wd6Bj5Cf0Ys2Tg7Nk%3D"].join("");
  assertSignedUrl("s3 temporary", `https://uploads.s3.us-east-1.amazonaws.com/team/a1/shot.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${["ASIA3M7QZ2", "PRT9LVXW8Y"].join("")}%2F20260924%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20260924T101010Z&X-Amz-Expires=3600&X-Amz-Security-Token=${sessionToken}&X-Amz-SignedHeaders=host&X-Amz-Signature=${signature}`);
});

test("every value findSecrets reports is masked: URL passwords, Authorization and Bearer values, and all token shapes", () => {
  // Split so repository secret scanners do not read a fixture as a live key.
  const password = ["Vq7mZ2rK", "9xLp4Tn8"].join("");
  const header = ["Hd3Jc5Ys0Ga", "Ku2Re7Nt4Mx9"].join("");
  const bearer = ["Rt9Vk4Np8W", "d3Hz6Jc1Qx"].join("");
  const shapes = [["ghs_", "Qx7Lm2Rt9Vk4Np8Wd3Hz6Jc1"].join(""), ["AIza", "Sy7Lm2Rt9Vk4Np8Wd3Hz6Jc1Qx7Lm2R"].join(""), ["xoxs-", "7342-Qx7Lm2Rt9Vk"].join("")];
  const cases = [
    `redis://worker:${password}@cache.internal:6379`,
    `Authorization: ${header}`,
    `curl -H "Authorization: Bearer ${bearer}"`,
    ...shapes,
  ];
  for (const text of cases) {
    const found = partitionSecrets(findSecrets(text), text).real;
    assert.ok(found.length > 0, `${text}: detected`);
    const masked = maskSecrets(text);
    assert.ok(masked.masked >= 1, `${text}: masked`);
    for (const value of found) assert.ok(!masked.text.includes(value), `${text}: no detected value survives`);
    assert.deepEqual(partitionSecrets(findSecrets(masked.text), masked.text).real, [], `${text}: nothing left to announce`);
  }
  assert.equal(maskSecrets(cases[0]!).text, "redis://worker:[redacted]@cache.internal:6379");
});

test("a value that is a code expression is not a credential, and masking leaves the source line readable", () => {
  // Field cases, 2026-09-30: reading these source lines back returned `[redacted]` inside the code, and an agent that
  // edited from that text wrote the placeholder into the file.
  const code = [
    "const tokens = match[1]!.split(/\\s+/).filter(Boolean);",
    "const ctxTokens = usage.ctxTokens;",
    "let apiKey = readKeySync(configPath);",
    "const projectKey = () => [project, key];",
    "const tokenizer = tokens.map((t) => t.trim());",
    "const firstToken = rows[0].id;",
    "const onlyToken = rows[0];",
    "tokens: number;",
    "const authToken = `tok_${value}`;",
  ];
  for (const line of code) {
    assert.deepEqual(findSecrets(line), [], line);
    const masked = maskSecrets(line);
    assert.equal(masked.text, line, `${line}: the line comes back unchanged`);
    assert.equal(masked.masked, 0, `${line}: nothing was masked`);
  }
});

test("a real key stays masked; a long mixed-case key is judged without backtracking", () => {
  // A Supabase anon key is a JWT that sits in a JSON value. Split so repository secret scanners do not read a fixture
  // as a live key.
  const jwt = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIn0", "0x3f9c2b7a1d4e8f6a2b5c9d7e1f4a8b6c3d2e5f9a"].join(".");
  const json = `{"supabaseAnonKey": "${jwt}"}`;
  assert.deepEqual(findSecrets(json), [jwt]);
  assert.deepEqual(maskSecrets(json), { text: `{"supabaseAnonKey": "[redacted]"}`, masked: 1 });
  // Thirty mixed-case groups: the shape that made the code-expression check backtrack exponentially and froze the
  // guard on a recorded tool result. It is a key, not code, so it must still be found and masked.
  const key = Array.from({ length: 30 }, (_, index) => `x${index % 10}${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[index]}y`).join("");
  assert.ok(looksLikeSecretValue(key));
  assert.deepEqual(findSecrets(`API_KEY=${key}`), [key]);
  assert.deepEqual(maskSecrets(`API_KEY=${key}`), { text: "API_KEY=[redacted]", masked: 1 });
});

test("a type name, a tagged template, and an optional chain are code too", () => {
  const code = [
    "const stored: Record<string, TokenRecord> = {};",
    "tokens: Record<string, TokenRecord>;",
    "const ctxTokens = joined.filter`\\s+/`;",
    "const tokens = opts?.tokens.filter(Boolean);",
    "const apiKey = props?.config?.apiKey ?? fallback;",
  ];
  for (const line of code) {
    const masked = maskSecrets(line);
    assert.equal(masked.masked, 0, `${line}: nothing was masked`);
    assert.deepEqual(findSecrets(line), [], line);
  }
});

// ── Share links: `security.shareLinkParams` names the query parameters that carry a share token, not a credential.

/** A listed share-link parameter keeps its token readable, and still leaves the machine redacted. */
function assertShareLink(name: string, text: string, shareLinkParams: string[]): void {
  const found = findSecrets(text);
  assert.ok(found.length > 0, `${name}: the URL carries credential-shaped values`);
  assert.deepEqual(partitionSecrets(found, text, shareLinkParams).real, [], `${name}: no notice`);
  assert.deepEqual(maskSecrets(text, shareLinkParams), { text, masked: 0 }, `${name}: no masking`);
  // Redaction before anything leaves the machine is unchanged: `redact()` does not read the list.
  for (const value of found) assert.ok(!redact(text).includes(value), `${name}: ${value} stays redacted on the way out`);
}

test("a listed share-link parameter keeps its token readable; unlisted, the same URL is masked", () => {
  // Field case, 2026-10-10: a RED share link is what opens the post, so masking the token returns a dead link.
  const url = `https://www.xiaohongshu.com/explore/6a313f5e000000001c0265f8?xsec_token=${opaque}&xsec_source=pc_search`;
  assertShareLink("xsec_token", url, ["xsec_token"]);
  assert.deepEqual(partitionSecrets(findSecrets(url), url).real, [opaque], "empty by default: still a notice");
  assert.equal(maskSecrets(url).masked, 1, "empty by default: still masked");
  assert.deepEqual(maskSecrets(url, []), maskSecrets(url), "an empty list changes nothing");
});

test("a credential by construction is masked even inside a listed parameter", () => {
  // A real key that a tool result puts in a listed parameter is still masked.
  const shapes = [["sk-", "live7Qx2Lm9Rt4Vk8Np3Wd6Hz1"].join(""), ["ghp_", "Qx7Lm2Rt9Vk4Np8Wd3Hz6Jc1Qx7Lm2R"].join(""), ["AKIA3M7QZ2", "PRT9LVXW8Y"].join("")];
  for (const value of shapes) {
    const url = `https://x.test/o?share_token=${value}`;
    assert.deepEqual(partitionSecrets(findSecrets(url), url, ["share_token"]).real, [value], `${value}: still real`);
    assert.equal(maskSecrets(url, ["share_token"]).masked, 1, `${value}: still masked`);
  }
  // A JWT is a credential by construction too, whatever parameter it sits in.
  const jwt = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIn0", "0x3f9c2b7a1d4e8f6a2b5c9d7e1f4a8b6c3d2e5f9a"].join(".");
  const url = `https://x.test/o?share_token=${jwt}`;
  assert.deepEqual(partitionSecrets(findSecrets(url), url, ["share_token"]).real, [jwt]);
  assert.equal(maskSecrets(url, ["share_token"]).masked, 1);
});

test("a listed value that also appears outside the URL is masked everywhere", () => {
  // The same rule as a signed URL: a value that is a credential where it also appears is not a stand-in.
  const reuse = `https://x.test/o?xsec_token=${opaque}&xsec_source=pc_search\nAPI_TOKEN=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(reuse), reuse, ["xsec_token"]).real, [opaque], "the second occurrence is outside the URL");
  assert.equal(maskSecrets(reuse, ["xsec_token"]).masked, 1);
});

test("a listed parameter excuses only its own value, and only a whole parameter name matches", () => {
  const listed = ["Qx7Lm2Rt9Vk4", "Np8Wd3Hz6Jc1"].join("");
  const unlisted = ["Rt9Vk4Np8W", "d3Hz6Jc1Qx7"].join("");
  const url = `https://x.test/o?xsec_token=${listed}&session_token=${unlisted}`;
  assert.deepEqual(partitionSecrets(findSecrets(url), url, ["xsec_token"]).real, [unlisted], "the unlisted parameter keeps its notice");
  assert.equal(maskSecrets(url, ["xsec_token"]).masked, 1, "and only that value is masked");
  assert.ok(maskSecrets(url, ["xsec_token"]).text.includes(listed), "the listed value survives");
  // A shorter parameter name is not the parameter: `?xsec_token=` is not `?sec_token=`.
  const prefixed = `https://x.test/o?xsec_token=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(prefixed), prefixed, ["sec_token"]).real, [opaque], "a shorter name does not match");
  assert.deepEqual(partitionSecrets(findSecrets(prefixed), prefixed, ["xsec_token"]).real, [], "the exact name does match");
  // A parameter name is matched with its case: `XSEC_TOKEN` is a different parameter.
  const upper = `https://x.test/o?XSEC_TOKEN=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(upper), upper, ["xsec_token"]).real, [opaque], "the name is matched with its case");
});

test("a JSON-escaped share link keeps the span inside its own parameter", () => {
  // A JSON body writes `&` as `\u0026` (Go's encoder does by default): six literal characters the span must end at,
  // or it runs over the next parameter's value and leaves it readable.
  const other = ["Rt9Vk4Np8W", "d3Hz6Jc1Qx7"].join("");
  const text = `{"url":"https://x.test/o?xsec_token=${opaque}\\u0026api_key=${other}"}`;
  assert.ok(!maskSecrets(text, ["xsec_token"]).text.includes(other), "the next parameter's value is masked");
  assert.ok(maskSecrets(text, ["xsec_token"]).masked >= 1, "something was masked");
});

test("a parameter name from the config is matched literally, so regex characters cannot widen the list", () => {
  const url = `https://x.test/o?sh.are_token=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(url), url, ["sh.are_token"]).real, [], "the literal name matches");
  // `.` in the config must not act as a wildcard: `shXare_token` is a different parameter.
  const other = `https://x.test/o?shXare_token=${opaque}`;
  assert.deepEqual(partitionSecrets(findSecrets(other), other, ["sh.are_token"]).real, [opaque]);
});

test("metric key=number pairs after token labels are not secrets; real token assignments still are", () => {
  for (const metric of [
    "tokenTurns: total=20260.8M",
    "tokens: count=1500k",
    "tokenStats: p95=12.4ms",
  ]) {
    assert.deepEqual(findSecrets(metric), [], `${metric} should not be flagged as a secret`);
    assert.deepEqual(maskSecrets(metric), { text: metric, masked: 0 }, `${metric} should not be masked`);
  }
  assert.equal(looksLikeSecretValue("total=20260.8M"), false);
  assert.equal(looksLikeSecretValue("count=1500k"), false);
  assert.equal(looksLikeSecretValue("p95=12.4ms"), false);

  for (const real of [
    "token: abc123DEF456",
    "api_key=Pa9ss(9xyz",
    'password="s3cr3tVal!"',
    "token=total_Ab9SecretKey",
  ]) {
    assert.ok(findSecrets(real).length >= 1, `${real} must still be detected as a secret`);
    assert.ok(maskSecrets(real).masked >= 1, `${real} must still be masked`);
  }
});

test("field code expressions, version pins, owner/repo slugs, and JSON-escaped prose are not masked; real credentials stay masked", () => {
  const benign = [
    "new_tokens = min(16, max_tokens)",
    "new_tokens = min(16, max(r.p.max_tokens - len(r.gen) for r in group))",
    "new_tokens = min(1024, max_tokens)",
    "new_tokens = min(CHUNK_SIZE, max_tokens)",
    "args.max_tokens = max(2048, min_len)",
    "tokens = list(range(100))",
    "tokens = tuple(ids[:10])",
    "tokens = encode_text_v2(text)",
    "token_cols = arr[:, 1:]",
    "token_cols = X_train[:, 1:]",
    "token_cols = data_2d[:, 1:]",
    "token_cols = [token_col_1, token_col_2]",
    "token_cols = [c for c in cols if c.startswith(\"tok\")]",
    "values, tokens = prompt_ids[1:], row[\"completion_input_ids\"]",
    "tokenspeed-triton==0.2.0",
    "tokenspeed-triton==0.2.0+cu124",
    "tokenspeed-triton==0.2.0.post1",
    "sk-shreyas18/repo-name",
    "\"id\": \"sk-shreyas18/sk-eval-model-v1-4bit\"",
    "sk-shreyas18-orgname/repo-name",
    "\"Authorization:\\n  Bearer policy...\"",
    "\"Authorization:\\nBearer policy\"",
    "\"Authorization:\\r\\n  Bearer PolicyHeader\"",
    "\"token:\\n\\nProject structure and requirements\"",
    "\"token:\\tSomeValue123\"",
    "\"rollout_max_tokens: 1536\\nrollout_max_episode_tokens: 2048\"",
  ];
  for (const sample of benign) {
    assert.deepEqual(findSecrets(sample), [], `${sample} must not match findSecrets`);
    assert.deepEqual(maskSecrets(sample), { text: sample, masked: 0 }, `${sample} must pass unmasked`);
  }

  const jobToken = ["k7Rm2Qx9Lp4Ns8Vt", "1Wd6Yc3Zb5Hf7Jg0"].join("");
  const skKey = ["sk-", "live7Qx2Lm9Rt4Vk8Np3Wd6Hz1"].join("");
  const ghpKey = ["ghp_", "Qk7mZ2pR9vT4xL8nW3sY6bD1cF5hJ0aM"].join("");
  const jwt = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "0x3f9c2b7a1d4e8f6a2b5c9d7e1f4a8b6c"].join(".");
  const bearerToken = ["Rt9Vk4Np8W", "d3Hz6Jc1Qx"].join("");
  const pem = ["-----BEGIN RSA PRIVATE KEY-----", "MIIEpAIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7", "-----END RSA PRIVATE KEY-----"].join("\n");

  for (const [label, text, raw] of [
    ["job token assignment", `DEPLOY_JOB_TOKEN=${jobToken}`, jobToken],
    ["sk key", `OPENAI_API_KEY=${skKey}`, skKey],
    ["github token", `TOKEN=${ghpKey}`, ghpKey],
    ["bearer jwt", `Authorization: Bearer ${jwt}`, jwt],
    ["json-escaped trailing newline keeps bearer token masked", `"Authorization: Bearer ${bearerToken}\\nHost: api.example.com"`, bearerToken],
    ["json-escaped trailing newline keeps assignment masked", `"API_KEY=${jobToken}\\nNEXT=1"`, jobToken],
    ["url password", `postgres://svc:${bearerToken}@db.internal:5432/app`, bearerToken],
    ["pem private key", pem, pem],
  ] as const) {
    const res = maskSecrets(text);
    assert.ok(res.masked >= 1, `${label} must be masked`);
    assert.equal(res.text.includes(raw), false, `${label} must not leak raw credential`);
  }
});
