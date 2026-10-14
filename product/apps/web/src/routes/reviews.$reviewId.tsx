import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ReviewId } from "@t3tools/contracts";
import { Schema } from "effect";
import { ConnectedReviewPage } from "../review/ReviewPage";
import { usePrimaryEnvironmentId } from "../state/environments";
const decodeEnvironmentId = Schema.decodeUnknownSync(EnvironmentId);

function ReviewRoute() {
  const { reviewId } = Route.useParams();
  const { environmentId } = Route.useSearch();
  const primary = usePrimaryEnvironmentId();
  return (
    <ConnectedReviewPage
      environmentId={environmentId ?? primary}
      reviewId={ReviewId.make(reviewId)}
    />
  );
}
export const Route = createFileRoute("/reviews/$reviewId")({
  validateSearch: (raw: Record<string, unknown>) =>
    raw.environmentId === undefined
      ? {}
      : { environmentId: decodeEnvironmentId(raw.environmentId) },
  component: ReviewRoute,
});
