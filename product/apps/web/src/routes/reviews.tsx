import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import { Schema } from "effect";
import { ConnectedReviewPage } from "../review/ReviewPage";
import { usePrimaryEnvironmentId } from "../state/environments";
const decodeEnvironmentId = Schema.decodeUnknownSync(EnvironmentId);

function ReviewsRoute() {
  const { environmentId } = Route.useSearch();
  const primary = usePrimaryEnvironmentId();
  const pathname = useLocation({ select: (location) => location.pathname });
  return pathname === "/reviews" ? (
    <ConnectedReviewPage environmentId={environmentId ?? primary} />
  ) : (
    <Outlet />
  );
}
export const Route = createFileRoute("/reviews")({
  validateSearch: (raw: Record<string, unknown>) =>
    raw.environmentId === undefined
      ? {}
      : { environmentId: decodeEnvironmentId(raw.environmentId) },
  component: ReviewsRoute,
});
