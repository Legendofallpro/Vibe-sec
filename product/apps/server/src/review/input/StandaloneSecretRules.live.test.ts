/** Original candidate only. Opt in with SECRET_PREPARATION_LIVE=1 and the pinned GITLEAKS_BINARY. */
import { it } from "@effect/vitest";
import * as Physical from "../testkit/PhysicalPreparationRig.ts";
import * as Rules from "./StandaloneSecretRules.ts";

const live = it.live.skipIf(process.env.SECRET_PREPARATION_LIVE !== "1");
const qualify = (fixture: Physical.SessionFixture) =>
  Physical.qualifySession(Rules.sourceReviewSecretPatterns, fixture);

live("candidate assignment masks an ASCII credential and its quoted assignment", () =>
  qualify({
    text: 'api_key = "SYNTHETIC_ALPHA_1234";\n',
    expectedText: `${"*".repeat(32)};\n`,
    exitCode: 10,
  }),
);

live("candidate assignment accepts the eight-character minimum", () =>
  qualify({ text: "password=AB12_CD3\n", expectedText: "*****************\n", exitCode: 10 }),
);

live("candidate assignment masks consecutive distinct values across line boundaries", () =>
  qualify({
    text: "api_key=AB12_CD3\npassword=EF56_GH7\n",
    expectedText: "****************\n*****************\n",
    exitCode: 10,
  }),
);

live("candidate assignment accepts a complete 256-character token", () =>
  qualify({
    text: `secret=${"S".repeat(256)}\n`,
    expectedText: `${"*".repeat(263)}\n`,
    exitCode: 10,
  }),
);

live("candidate assignment leaves a seven-character value unchanged", () =>
  qualify({ text: "secret=SHORT12\n", expectedText: "secret=SHORT12\n", exitCode: 0 }),
);

live("candidate assignment cannot partially match a token over 256 characters", () => {
  const text = `secret=${"S".repeat(257)}\n`;
  return qualify({ text, expectedText: text, exitCode: 0 });
});

live("candidate assignment leaves a public identifier label unchanged", () =>
  qualify({
    text: 'public_api_key = "SYNTHETIC_PUBLIC_123456";\n',
    expectedText: 'public_api_key = "SYNTHETIC_PUBLIC_123456";\n',
    exitCode: 0,
  }),
);

live("candidate assignment conservatively masks a matching public example", () =>
  qualify({
    text: 'password="example123";\n',
    expectedText: "*********************;\n",
    exitCode: 10,
  }),
);

live("candidate Bearer header masks the complete token and preserves CRLF", () =>
  qualify({
    text: "Authorization: Bearer SYNTHETIC_BEARER_123456==\r\n",
    expectedText: `Authorization:${"*".repeat(33)}\r\n`,
    exitCode: 10,
  }),
);

live("candidate Bearer header leaves an eleven-character token unchanged", () =>
  qualify({
    text: "Authorization: Bearer SHORT_12345\r\n",
    expectedText: "Authorization: Bearer SHORT_12345\r\n",
    exitCode: 0,
  }),
);

live("candidate Bearer cannot partially match a token over 256 characters", () => {
  const text = `Authorization: Bearer ${"B".repeat(257)}\n`;
  return qualify({ text, expectedText: text, exitCode: 0 });
});

live("candidate PEM private-key block masks each multiline body and marker", () =>
  qualify({
    text: "-----BEGIN PRIVATE KEY-----\nU1lOVEhFVElDX09O\nTFlfS0VZXzEyMzQ1\n-----END PRIVATE KEY-----\n",
    expectedText: `${"*".repeat(27)}\n****************\n****************\n${"*".repeat(25)}\n`,
    exitCode: 10,
  }),
);

live("candidate PEM leaves a public certificate block unchanged", () => {
  const text =
    "-----BEGIN CERTIFICATE-----\nU1lOVEhFVElDX09O\nTFlfS0VZXzEyMzQ1\n-----END CERTIFICATE-----\n";
  return qualify({ text, expectedText: text, exitCode: 0 });
});

live("candidate PEM leaves mismatched private-key type labels unchanged", () => {
  const text = "-----BEGIN RSA PRIVATE KEY-----\nU1lOVEhFVElDX09O\n-----END EC PRIVATE KEY-----\n";
  return qualify({ text, expectedText: text, exitCode: 0 });
});

live("candidate URI password masks the complete userinfo and retains the public host", () =>
  qualify({
    text: "https://fixture-user:SYNTHETIC_URI_1234@example.invalid/public\n",
    expectedText: `${"*".repeat(40)}example.invalid/public\n`,
    exitCode: 10,
  }),
);

live("candidate URI one-character password propagates to every exact occurrence", () =>
  qualify({
    text: "ssh://u:x@example.invalid\n",
    expectedText: "**********e*ample.invalid\n",
    exitCode: 10,
  }),
);

live("candidate URI leaves a public URL without userinfo unchanged", () =>
  qualify({
    text: "https://example.invalid/public\n",
    expectedText: "https://example.invalid/public\n",
    exitCode: 0,
  }),
);

live("candidate URI cannot partially match a password over 256 characters", () => {
  const text = `https://fixture-user:${"P".repeat(257)}@example.invalid\n`;
  return qualify({ text, expectedText: text, exitCode: 0 });
});

live("candidate URI leaves u+tag outside the declared username alphabet unchanged", () =>
  qualify({
    text: "https://u+tag:SYNTHETIC_URI_1234@example.invalid\n",
    expectedText: "https://u+tag:SYNTHETIC_URI_1234@example.invalid\n",
    exitCode: 0,
  }),
);

live("candidate omissions leave an unknown credential label unchanged", () =>
  qualify({
    text: 'credential = "SYNTHETIC_UNKNOWN_123456";\n',
    expectedText: 'credential = "SYNTHETIC_UNKNOWN_123456";\n',
    exitCode: 0,
  }),
);

live("candidate omissions leave an unlabelled synthetic value unchanged", () =>
  qualify({
    text: "SYNTHETIC_UNLABELLED_123456\n",
    expectedText: "SYNTHETIC_UNLABELLED_123456\n",
    exitCode: 0,
  }),
);

live("candidate omissions leave a base64 representation unchanged without decoding", () =>
  qualify({
    text: "YXBpX2tleT1TWU5USEVUSUNfRU5DT0RFRF8xMjM0NTY=\n",
    expectedText: "YXBpX2tleT1TWU5USEVUSUNfRU5DT0RFRF8xMjM0NTY=\n",
    exitCode: 0,
  }),
);

live("candidate omissions leave an escaped assignment value unchanged", () =>
  qualify({
    text: 'api_key="SYNTHETIC\\_ESCAPED_123456";\n',
    expectedText: 'api_key="SYNTHETIC\\_ESCAPED_123456";\n',
    exitCode: 0,
  }),
);

live("candidate omissions leave a Unicode credential value unchanged", () =>
  qualify({
    text: 'password="秘密SYNTHETIC123456";\n',
    expectedText: 'password="秘密SYNTHETIC123456";\n',
    exitCode: 0,
  }),
);
