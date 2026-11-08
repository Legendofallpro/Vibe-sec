# Authorization on the Node.js HTTP access path

Use this guidance when an observed boundary decides whether a principal may act on a resource:
an HTTP route, a handler mounted behind middleware, a session or token check, a role or permission
gate, or an owner lookup. The question is whether the server binds the request's authenticated
identity and its authority to the specific operation before the effect happens.

## Read the access path

1. Name the lower-trust actor, the credential or session it presents, and the entry point that
   accepts the request.
2. Follow the request through each middleware, guard, router mount, and handler. Record where
   authentication and authorization run, where they are skipped, and what each layer assumes the
   next layer has already established.
3. Name the protected resource and the read, write, delete, or disclosure the handler performs.
4. State the rule that should hold: an established principal, a required role or permission, an
   owner or tenant match, or an explicit public allowance.
5. Find the strongest control that enforces that rule, then trace whether it actually runs for this
   actor, this operation, and this route. Compare sibling, legacy, admin, batch, retry, and error
   paths that reach the same effect.

## Authentication on the access path

- A protected handler must receive an established principal. Check whether authentication is
  attached globally, at the router, in a per-handler call, or nowhere. A control that exists in one
  mount is not evidence for another mount.
- Treat an identity taken from a body, query parameter, header, cookie, or client-controlled claim
  as untrusted until the server verifies it and binds it to this request. A verified credential for
  another audience, environment, or session does not authorize this one.
- Check default-deny behavior. An unmatched route, method override, error path, or fallback handler
  must not reach a handler that assumes authentication already happened.
- Check that a failed or absent credential cannot be converted into an anonymous principal with the
  same authority, and that a stale session or revoked credential does not keep authorizing.

## Object ownership

- An identifier supplied by the request is a selector, not proof of access. The lookup that returns
  the object must bind it to the authenticated principal or tenant, or the handler must compare the
  recorded owner after a lookup that cannot return another principal's object.
- Compare fetch-then-check with a scoped query. A check after the fetch still leaks the object if
  the response, error, timing, or side effect reveals it, and a scoped list that filters after
  loading has the same problem.
- Apply the same binding to nested resources, relation traversal, lists, counts, aggregates, bulk
  updates, exports, and background work. An owner field accepted from the request body must not be
  allowed to replace the recorded owner.

## Role and permission checks

- Evaluate roles and permissions on the server from trusted state for the specific operation. A
  role or scope copied from the client, a stale token claim, or a route-group assumption is not
  authority.
- Check that the control restricts the operation, not only the route prefix. Admin, support,
  legacy, and bulk paths often reach the same handler with a weaker check.
- Prefer an explicit allow for the required permission. An unknown or missing role should not
  fall through to an allowed branch.

## Reason and report

State a hypothesis as actor, resource, violated rule, necessary conditions, strongest preventing
control, and the supported or unresolved outcome. Trace a lower-trust input through each control to
a concrete effect, and look for permitted behavior that weakens the claim.

A finding is a model proposal. The backend assigns evidence states from recorded evidence and
managed observations. Do not claim that a request was sent, a control was bypassed, or a response
was observed unless a managed observation records it. An investigated unit records work performed;
it never means the code is secure. Respect the request and time budget. When capacity runs out,
leave the unit unfinished and list its remaining work rather than implying that coverage is
complete.
