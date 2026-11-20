import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";

const markdownComponents: Components = { img: ({ alt }) => <span>{alt}</span> };

/** Sanitized Markdown shared by the recorded report and the plain comparison output. */
export function ReviewMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown skipHtml rehypePlugins={[rehypeSanitize]} components={markdownComponents}>
      {children}
    </ReactMarkdown>
  );
}
