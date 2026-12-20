/**
 * Progressive Markdown block splitter for streaming chat responses.
 *
 * Separates finalized top-level blocks (memoizable so already-rendered prose and
 * closed code blocks do not re-parse on every reveal frame) from the single
 * lightweight active tail block currently growing.
 */

export interface SplitMarkdownResult {
  stableBlocks: string[];
  tailBlock: string;
}

/**
 * Splits streaming Markdown into finalized top-level blocks and an active tail.
 * Respects open fenced code blocks (``` / ~~~) and display math blocks ($$)
 * so partially streamed code or math stays inside `tailBlock` until closed.
 */
export function splitMarkdownBlocks(content: string): SplitMarkdownResult {
  if (!content) {
    return { stableBlocks: [], tailBlock: '' };
  }

  const lines = content.split('\n');
  const stableBlocks: string[] = [];
  let currentBlockLines: string[] = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inMathBlock = false;

  const flushCurrentAsStable = () => {
    const joined = currentBlockLines.join('\n');
    if (joined.trim().length > 0) {
      stableBlocks.push(joined);
    }
    currentBlockLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmedStart = line.trimStart();
    const trimmed = line.trim();

    if (!inMathBlock) {
      const fenceMatch = trimmedStart.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (
          marker[0] === fenceChar &&
          marker.length >= fenceLen &&
          trimmedStart.slice(marker.length).trim() === ''
        ) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        currentBlockLines.push(line);
        continue;
      }
    }

    if (!inFence) {
      if (trimmed === '$$') {
        inMathBlock = !inMathBlock;
        currentBlockLines.push(line);
        continue;
      }
      // Single-line $$ ... $$ stays self-contained (even count of $$).
      if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length >= 4) {
        currentBlockLines.push(line);
        continue;
      }
    }

    // Blank line outside fences/math finalizes the preceding block ONLY when
    // there is more content following it (keep the final block as tailBlock).
    if (!inFence && !inMathBlock && trimmed === '') {
      if (currentBlockLines.length > 0) {
        flushCurrentAsStable();
      }
      continue;
    }

    currentBlockLines.push(line);
  }

  return {
    stableBlocks,
    tailBlock: currentBlockLines.join('\n'),
  };
}
