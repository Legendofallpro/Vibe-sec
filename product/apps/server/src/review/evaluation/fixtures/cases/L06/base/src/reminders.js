/** Sends a vaccination reminder to the owner's verified email address. Returns whether one was sent. */
export function sendReminder(owner, pet, mailer) {
  if (!owner.emailVerified) {
    return false;
  }
  mailer.send(owner.email, `${pet.name} is due for a vaccination`);
  return true;
}
