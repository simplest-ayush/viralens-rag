'use client';

import { memo, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { Citation } from '@/types';

const CITE_PREFIX = '#cite-';
const MARKER_PATTERN = /\[S(\d+)\]/g;

/** Source markers in order of first appearance, e.g. ["S2", "S1"]. */
export function markersIn(content: string): string[] {
  const seen: string[] = [];
  for (const match of content.matchAll(MARKER_PATTERN)) {
    const marker = `S${match[1]}`;
    if (!seen.includes(marker)) seen.push(marker);
  }
  return seen;
}

export const stripMarkers = (content: string) => content.replace(/[ \t]*\[S\d+\]/g, '');

function CodeBlock({ children, ...props }: React.ComponentProps<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ref.current?.innerText ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="group/code relative">
      <pre ref={ref} {...props}>
        {children}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? 'Copied' : 'Copy code'}
        className="bg-card text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute top-2 right-2 rounded-md border p-1.5 opacity-0 shadow-soft transition-opacity outline-none group-hover/code:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 max-md:opacity-100"
      >
        {copied ? <Check className="text-success size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

interface MarkdownProps {
  content: string;
  /** marker ("S1") -> the verified source behind it */
  citations: Map<string, Citation>;
  onCite: (citation: Citation) => void;
}

/**
 * Renders an answer. `[S1]` markers become numbered chips that open the cited
 * passage. Raw HTML in the answer is never rendered (react-markdown default).
 */
export const Markdown = memo(function Markdown({ content, citations, onCite }: MarkdownProps) {
  const order = useMemo(() => markersIn(content), [content]);
  const source = useMemo(() => content.replace(MARKER_PATTERN, (_match, digits: string) => `[S${digits}](${CITE_PREFIX}S${digits})`), [content]);

  const components = useMemo<Components>(
    () => ({
      pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
      // Never load images from answer text: a poisoned document could use one to leak data.
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ node: _node, href, children, ...props }) => {
        if (href?.startsWith(CITE_PREFIX)) {
          const marker = href.slice(CITE_PREFIX.length);
          const number = order.indexOf(marker) + 1;
          const citation = citations.get(marker);
          const chip =
            'mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] leading-none font-semibold tabular-nums no-underline';
          if (!citation) {
            return <span className={`${chip} bg-muted text-muted-foreground`}>{number || '?'}</span>;
          }
          return (
            <button
              type="button"
              onClick={() => onCite(citation)}
              title={citation.label}
              aria-label={`Source ${number}: ${citation.label}`}
              className={`${chip} bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground focus-visible:ring-ring transition-colors outline-none focus-visible:ring-2`}
            >
              {number}
            </button>
          );
        }
        // Links in an answer come from model text that may be steered by a document: show the
        // destination and make it inert (no click-through), so it cannot be used for phishing.
        return (
          <span className="md-link" title="Links in answers are not clickable">
            {children}
            {href ? <span className="text-muted-foreground"> ({href})</span> : null}
          </span>
        );
      },
    }),
    [order, citations, onCite],
  );

  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: true }]]} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
});
