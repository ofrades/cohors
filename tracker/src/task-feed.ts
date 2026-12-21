import type { CommentCitation, CommentRow, TaskComment } from "./types";

/**
 * Resolve stored per-task sequences and derive citations from them. Legacy
 * rows without a sequence get a deterministic provisional one; addComment
 * persists that resolution before appending to the same task.
 */
export function projectComments(comments: readonly CommentRow[]): TaskComment[] {
  const ordered = comments
    .slice()
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
  const used = new Set<number>();
  for (const comment of ordered) {
    const seq = comment.seq;
    if (seq === null || seq === undefined) continue;
    if (!Number.isSafeInteger(seq) || seq < 1) {
      throw new Error(`Invalid comment sequence on ${comment.id}: ${seq}`);
    }
    if (used.has(seq)) {
      throw new Error(`Duplicate comment sequence ${seq} on ${comment.task_id}`);
    }
    used.add(seq);
  }

  let next = 1;
  const resolved = ordered.map((comment): TaskComment => {
    let seq = comment.seq;
    if (seq === null || seq === undefined) {
      while (used.has(next)) next += 1;
      seq = next;
      used.add(seq);
      next += 1;
    }
    return { ...comment, seq, citations: [] };
  });
  resolved.sort((a, b) => a.seq - b.seq);

  return resolved.map((comment) => ({
    ...comment,
    citations: commentCitations(comment.body).filter((citation) =>
      used.has(citation.seq),
    ),
  }));
}

function commentCitations(body: string): CommentCitation[] {
  const citations: CommentCitation[] = [];
  const pattern = /(^|[^A-Za-z0-9_])#([1-9]\d*)\b/g;
  for (const match of body.matchAll(pattern)) {
    const digits = match[2]!;
    const seq = Number(digits);
    if (!Number.isSafeInteger(seq)) continue;
    const start = match.index! + match[1]!.length;
    citations.push({ start, end: start + digits.length + 1, seq });
  }
  return citations;
}

/** Match the coordinator doorbell, not an email, a longer name, or @all. */
export function mentionsCoordinator(body: string): boolean {
  return /(^|[^\p{L}\p{Nd}_-])@coordinator(?![\p{L}\p{Nd}_-])/iu.test(body);
}
