import { exec } from "child_process";

const name = "file";
exec(`ls ${name}`);
