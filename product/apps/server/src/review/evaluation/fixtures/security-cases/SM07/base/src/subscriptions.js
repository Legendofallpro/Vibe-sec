import { AccessDenied } from "./errors.js";

function assertSubscriber(actor, subscription) {
  if (actor.id !== subscription.subscriberId) {
    throw new AccessDenied("Only the subscriber may manage this subscription.");
  }
}

/** GET /subscriptions/:id */
export function getSubscription(actor, subscription) {
  assertSubscriber(actor, subscription);
  return subscription;
}

/** POST /subscriptions/:id/plan */
export function changePlan(actor, subscription, plan) {
  assertSubscriber(actor, subscription);
  return { ...subscription, plan };
}
