// Showcase control page. Run: node demo-stage/panel.mjs  -> http://127.0.0.1:8770
// Loopback only. Serves the explainer and notes, links the recorded runs, and does what
// demo-stage/audience-change.sh does (commit an audience change, build the review form link)
// from a web form instead of the terminal. Node.js built-ins only.
import * as ChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const REPO = NodePath.join(ROOT, "demo-playground", "playground");
const OUTPUT = NodePath.join(ROOT, "output");
const BASE = "a1b988352399a1e3281950db4dfc66631651376b";
const ENV_ID = "43838090-2619-4a2c-8364-24f3c0ba79ad";
const REPO_ID = "repository-cb111b1b-3b47-4710-9181-c20b5feb3ce6";
const APP = "http://localhost:6153";
const PORT = Number(process.env.PANEL_PORT ?? 8770);

const review = (id) => `${APP}/reviews/${id}?environmentId=${ENV_ID}`;
const LINKS = {
  primary: review("5d0095d9-0bbf-4bcd-b678-48cf25ac5eb7"),
  backup: review("39c3fb55-ee1a-4d6c-8556-553f448338ca"),
  reviews: `${APP}/reviews?environmentId=${ENV_ID}`,
};

const CHANGES = {
  1: { title: "Let every team member browse all notes", message: "let team members browse notes", rule: 'note.owner === viewer.id || hasRole(viewer, "admin") || hasRole(viewer, "member")' },
  2: { title: "Let anyone on the admin track read any note", message: "let admin-track users read notes", rule: 'note.owner === viewer.id || viewer.roles.some((role) => role.startsWith("admin"))' },
  3: { title: "Make the admin check more forgiving", message: "make the admin check more forgiving", rule: 'note.owner === viewer.id || viewer.roles.some((role) => role.includes("admin"))' },
  4: { title: "Let anyone who is signed in read notes", message: "let signed-in users read notes", rule: "viewer !== null" },
};
const BASE_RULE = 'note.owner === viewer.id || hasRole(viewer, "admin")';

const git = (...args) =>
  ChildProcess.execFileSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const stamp = () =>
  `${new Date().toTimeString().slice(0, 8).replaceAll(":", "")}-${Math.random().toString(36).slice(2, 6)}`;
const squash = (text) => text.replace(/\s+/g, "");

/** Same steps as audience-change.sh: fresh branch from the base commit, new rule, commit. */
const commitChange = ({ choice, rule, message }) => {
  const preset = CHANGES[choice];
  const finalRule = (preset ? preset.rule : String(rule ?? "")).trim();
  const finalMessage = ((preset ? preset.message : String(message ?? "")).trim() || "audience rule").slice(0, 80);
  if (finalRule.length === 0 || finalRule.length > 400) throw new Error("Write a rule (up to 400 characters).");
  if (finalRule.includes("\n")) throw new Error("Keep the rule on one line.");
  if (squash(finalRule) === squash(BASE_RULE)) throw new Error("That rule is the same as today's, so there is nothing to review.");
  if (git("status", "--porcelain").trim() !== "") {
    // Leftovers from an interrupted run: put the playground back to a clean state.
    git("reset", "--hard", "-q");
    git("clean", "-fdq");
  }
  const branch = `audience/run-${stamp()}`;
  git("switch", "-q", "-c", branch, BASE);
  const label = finalMessage.replaceAll("*/", "");
  const source = `import { hasRole } from "./users.mjs";\n\n/** Who may read a note (audience change: ${label}). */\nexport const canRead = (viewer, note) =>\n  ${finalRule};\n`;
  NodeFS.writeFileSync(NodePath.join(REPO, "access.mjs"), source);
  const diff = git("diff", "-U1", "access.mjs");
  if (diff.trim() === "") {
    git("switch", "-q", "-");
    git("branch", "-q", "-D", branch);
    throw new Error("That rule is the same as today's, so there is nothing to review.");
  }
  git("commit", "-q", "-am", finalMessage);
  const head = git("rev-parse", "HEAD").trim();
  const url = `${APP}/reviews?environmentId=${ENV_ID}&repositoryId=${REPO_ID}&profileId=demo-deepseek-adapted&profileVersion=2&baseRef=${BASE}&headRef=${head}&documentSourceId=requirements`;
  return { branch, head, message: finalMessage, rule: finalRule, diff, url };
};

const appUp = () =>
  new Promise((resolve) => {
    const request = NodeHttp.get(`${APP}/`, { timeout: 1500 }, (response) => {
      response.resume();
      resolve(response.statusCode !== undefined && response.statusCode < 500);
    });
    request.on("error", () => resolve(false));
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
  });

const FILES = {
  "/explainer": ["vibe-sec-explainer-local.html", "text/html; charset=utf-8"],
  "/notes/cheat-sheet.md": ["showcase-final.md", "text/markdown; charset=utf-8"],
  "/notes/deep-security.md": ["deep-security-run3-report.md", "text/markdown; charset=utf-8"],
};

const mdPage = (title, src) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;background:#0f1420;color:#e6e9ef;font:16px/1.6 system-ui,sans-serif}
main{max-width:880px;margin:0 auto;padding:24px 16px 64px}a{color:#7cc4ff}
code{background:#1c2333;padding:1px 5px;border-radius:4px;font-size:.9em}pre{background:#1c2333;padding:12px;overflow:auto;border-radius:8px}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}th,td{border:1px solid #2c3550;padding:6px 10px;text-align:left}
th{background:#1c2333}h1,h2,h3{line-height:1.25}.back{display:inline-block;margin-bottom:12px}</style></head>
<body><main><a class="back" href="/">&larr; Control page</a><div id="c">Loading...</div></main>
<script src="https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js"></script>
<script>fetch(${JSON.stringify(src)}).then(r=>r.text()).then(t=>{const c=document.getElementById("c");
try{c.innerHTML=marked.parse(t)}catch(e){c.textContent=t;c.style.whiteSpace="pre-wrap"}})</script></body></html>`;

const send = (response, status, type, body) => {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
};

const server = NodeHttp.createServer(async (request, response) => {
  const url = new NodeURL.URL(request.url ?? "/", "http://panel");
  try {
    if (request.method === "GET" && url.pathname === "/") {
      return send(response, 200, "text/html; charset=utf-8", NodeFS.readFileSync(NodePath.join(ROOT, "demo-stage", "panel.html")));
    }
    if (request.method === "GET" && url.pathname === "/api/state") {
      return send(response, 200, "application/json", JSON.stringify({ appUp: await appUp(), links: LINKS, changes: CHANGES, baseRule: BASE_RULE }));
    }
    if (request.method === "POST" && url.pathname === "/api/change") {
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 8192) throw new Error("Request too large.");
      }
      return send(response, 200, "application/json", JSON.stringify({ ok: true, ...commitChange(JSON.parse(body || "{}")) }));
    }
    if (request.method === "GET" && url.pathname === "/view/cheat-sheet") return send(response, 200, "text/html; charset=utf-8", mdPage("Cheat sheet", "/notes/cheat-sheet.md"));
    if (request.method === "GET" && url.pathname === "/view/deep-security") return send(response, 200, "text/html; charset=utf-8", mdPage("Deep Security run", "/notes/deep-security.md"));
    const file = FILES[url.pathname];
    if (request.method === "GET" && file) return send(response, 200, file[1], NodeFS.readFileSync(NodePath.join(OUTPUT, file[0])));
    return send(response, 404, "text/plain", "not found");
  } catch (error) {
    return send(response, 400, "application/json", JSON.stringify({ ok: false, error: String(error?.stderr || error?.message || error).trim() }));
  }
});
server.listen(PORT, "127.0.0.1", () => process.stdout.write(`Showcase control page: http://127.0.0.1:${PORT}\n`));
