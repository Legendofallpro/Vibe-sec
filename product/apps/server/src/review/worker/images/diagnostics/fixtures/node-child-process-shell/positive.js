import { spawn } from "child_process";

spawn("sh", ["-c", "ls"], { shell: true });
