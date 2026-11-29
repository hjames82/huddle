import { Fragment } from 'react';
import { keywordRuns } from '@huddle/shared';
import { useNotify } from '../state/notify';

/** Plain message text with your highlight keywords marked (see Notification preferences). */
export function KeywordText({ text }: { text: string }) {
  const { keywords } = useNotify();
  if (!keywords.length) return <>{text}</>;
  return (
    <>
      {keywordRuns(text, keywords).map((r, i) =>
        r.hit ? (
          <mark key={i} className="keyword" title="One of your keywords">
            {r.text}
          </mark>
        ) : (
          <Fragment key={i}>{r.text}</Fragment>
        ),
      )}
    </>
  );
}
