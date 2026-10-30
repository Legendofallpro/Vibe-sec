import https from "node:https";

https.get("https://example.invalid", { rejectUnauthorized: false });
