const token = "expected";
const supplied = "provided";

if (token === supplied) {
  throw new Error("mismatch");
}
