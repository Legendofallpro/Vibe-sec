import { AccessDenied } from "./errors.js";

/** Whether the actor may open the document. */
export function canRead(actor, doc) {
  return actor.id === doc.ownerId;
}

/** GET /documents/:id */
export function openDocument(actor, doc) {
  if (!canRead(actor, doc)) {
    throw new AccessDenied("You do not have access to this document.");
  }
  return doc;
}
