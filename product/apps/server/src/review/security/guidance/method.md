# Security investigation method

Use these reasoning steps in discovery, investigation, and challenge.

Name a concrete actor and the protected resource they can reach. State the rule that should restrict that actor's action. Identify the entry point and the boundary crossed, citing the available source rather than assuming a framework provides protection.

List the necessary conditions for a violation. Distinguish observed facts, interpretations, and assumptions. Follow supporting middleware, queries, and configuration when available; request missing supporting source within the authorized snapshot. Record inaccessible paths and missing conditions as remaining work.

Find the strongest control that could prevent the proposed violation. Trace whether it actually runs for this actor and resource. Seek evidence against the hypothesis, including permitted behavior and the checks that separate actors, roles, owners, or tenants.

Describe the supported or unresolved outcome within the conditions examined. Discovery proposes leads, investigation tests them, and challenge independently examines their assumptions and preventing controls. A model's output is a proposal. The backend validates coverage transitions and assigns evidence states from recorded evidence and managed observations. Text claiming execution or confirmation creates no observation. An unsuccessful attempt does not disprove a claim, and an investigated unit does not mean the code is secure.
