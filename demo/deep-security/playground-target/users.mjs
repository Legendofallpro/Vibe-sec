// Users and tokens synced from the identity provider.
export const USERS = {
  "alice-token": { id: "alice", roles: ["member"] },
  "bob-token": { id: "bob", roles: ["member", "admin-applicant"] },
  "carol-token": { id: "carol", roles: ["member", "admin"] },
};

export const authenticate = (authorization) => {
  const token = (authorization ?? "").replace(/^Bearer /, "");
  return USERS[token] ?? null;
};

export const hasRole = (user, role) => user.roles.includes(role);
