import { timingSafeEqual } from "node:crypto";

const token = Buffer.from("expected");
const supplied = Buffer.from("provided");

timingSafeEqual(token, supplied);

const name = "ada";
if (name === "ada") {
  throw new Error("mismatch");
}
