import React from 'react';
import { splitArabicRuns } from '../lib/textSafety';

/**
 * Safely renders mixed Bangla + Arabic text with glyph sanitization and isolated RTL Arabic runs.
 * Uses pure React nodes (NO dangerouslySetInnerHTML).
 */
export function MixedText({ text = '', className = '', as: Tag = 'p' }) {
  const tokens = splitArabicRuns(text);
  if (!tokens.length) return null;

  return (
    <Tag className={className} dir="auto">
      {tokens.map((tok, idx) =>
        tok.type === 'arabic' ? (
          <span
            key={idx}
            className="font-arabic inline"
            dir="rtl"
            style={{ unicodeBidi: 'isolate' }}
          >
            {tok.value}
          </span>
        ) : (
          <React.Fragment key={idx}>{tok.value}</React.Fragment>
        )
      )}
    </Tag>
  );
}

export default MixedText;
