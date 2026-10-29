import { describe, expect, it } from "@effect/vitest";
import { maskSecrets } from "./DeepSecurityMasking.ts";

describe("maskSecrets", () => {
  it("masks learned secrets in every common spelling", () => {
    const secret = "canary-Value-1234";
    const encoded = Buffer.from(secret).toString("base64");
    const result = maskSecrets(`token ${secret} and ${encoded} and "${secret}"`, [secret]);
    expect(result.text).not.toContain(secret);
    expect(result.text).not.toContain(encoded);
    expect(result.masked).toBe(true);
  });

  it("masks credential shapes nobody told us about", () => {
    const samples = [
      "Authorization: Bearer abcdef0123456789abcdef",
      "key sk-abcdefghijklmnopqrstuvwx",
      "gh token ghp_abcdefghijklmnopqrstuvwxyz0123",
      "aws AKIAABCDEFGHIJKLMNOP",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456",
      "password=hunter2hunter2",
      "DB_PASSWORD=hunter2hunter2",
      '{"api_key": "abcd1234efgh5678"}',
      "-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n-----END RSA PRIVATE KEY-----",
    ];
    for (const sample of samples) {
      const result = maskSecrets(sample, []);
      expect(result.masked, sample).toBe(true);
      expect(result.text, sample).toContain("[REDACTED]");
    }
    expect(maskSecrets("password=hunter2hunter2", []).text).toBe("password=[REDACTED]");
  });

  it("leaves ordinary text alone", () => {
    const text = "GET /notes/42 returned 200 for bob";
    expect(maskSecrets(text, ["", "ab"])).toEqual({ text, masked: false });
  });
});
