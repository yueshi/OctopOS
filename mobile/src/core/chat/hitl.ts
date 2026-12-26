/**
 * Human-in-the-loop (HITL) payloads for the mobile chat.
 *
 * Pure data helpers: normalize the server's interrupt envelope, extract
 * `ask_user_question` questions, and build the `decisions` / `hitl_policy`
 * payloads the resume endpoint validates. No React Native imports.
 */

export interface HitlActionRequest {
  name: string;
  args?: unknown;
  description?: string;
}

export interface HitlReviewConfig {
  action_name: string;
  allowed_decisions: string[];
}

export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  question: string;
  header?: string;
  options?: AskOption[];
  multi_select?: boolean;
}

export type HitlDecision =
  | { type: 'approve' }
  | { type: 'reject'; message?: string }
  | { type: 'respond'; message: string };

export type HitlPolicy =
  | { mode: 'allow_tools'; tools: string[] }
  | { mode: 'allow_all' };

export type HitlApprovalChoice = 'approve' | 'reject' | 'allow_tool' | 'allow_all';

export type HitlResolution = 'approve' | 'allow_tool' | 'allow_all';

/** A parsed live `hitl_required.request` or history `hitl_pending` payload. */
export interface HitlRequestData {
  /** Empty when the server did not echo the pending id. */
  pendingId: string;
  actions: HitlActionRequest[];
  reviewConfigs: HitlReviewConfig[];
  questions: AskQuestion[];
  summary: string;
  detail?: string;
}

/** One persisted `entry.hitl` record on an assistant history message. */
export interface HitlHistoryRecord extends HitlRequestData {
  status: 'pending' | 'approved' | 'rejected';
  resolution?: HitlResolution;
  message?: string;
}

/** Sentinel choice that reveals the free-text input for a question. */
export const ASK_OTHER = '__other__';

export const ASK_TOOL_NAMES: ReadonlySet<string> = new Set([
  'ask_user_question',
  'ask_creator',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }
  const text = raw.trim();
  if (!text) {
    return raw;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return raw;
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Unwrap LangGraph `{value: ...}` interrupt envelopes (max 3 levels). */
export function normalizeHitlRequest(raw: unknown): Record<string, unknown> {
  const fallback = asRecord(raw) ?? {};
  let current: unknown = raw;
  for (let i = 0; i < 3; i += 1) {
    const obj = asRecord(current);
    if (!obj) {
      return fallback;
    }
    if (Array.isArray(obj.action_requests)) {
      return obj;
    }
    if (asRecord(obj.value)) {
      current = obj.value;
      continue;
    }
    break;
  }
  return fallback;
}

function normalizeAction(raw: unknown): HitlActionRequest | null {
  const record = asRecord(raw);
  if (!record) {
    return null;
  }
  const name = text(record.name);
  if (!name) {
    return null;
  }
  const action: HitlActionRequest = { name };
  if ('args' in record) {
    action.args = record.args;
  }
  const description = text(record.description);
  if (description) {
    action.description = description;
  }
  return action;
}

function normalizeReviewConfigs(raw: unknown): HitlReviewConfig[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: HitlReviewConfig[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const name = text(record?.action_name);
    if (!record || !name) {
      continue;
    }
    const allowed = Array.isArray(record.allowed_decisions)
      ? record.allowed_decisions
          .map((value) => text(value))
          .filter((value) => value.length > 0)
      : [];
    out.push({ action_name: name, allowed_decisions: allowed });
  }
  return out;
}

function normalizeQuestion(raw: unknown): AskQuestion | null {
  const record = asRecord(raw);
  if (!record) {
    return null;
  }
  const question =
    text(record.question) || text(record.prompt) || text(record.text);
  if (!question) {
    return null;
  }
  const options = Array.isArray(record.options)
    ? record.options
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => {
          const label = text(item.label);
          const description = text(item.description);
          return {
            label,
            ...(description ? { description } : {}),
          };
        })
        .filter((item) => item.label.length > 0)
    : undefined;
  return {
    question,
    ...(text(record.header) ? { header: text(record.header) } : {}),
    ...(record.multi_select === true ? { multi_select: true } : {}),
    ...(options && options.length > 0 ? { options } : {}),
  };
}

/** Parse `questions` out of an `ask_user_question` action's args. */
export function questionsFromArgs(args: unknown): AskQuestion[] {
  const parsed = asRecord(parseJson(args));
  if (!parsed) {
    return [];
  }
  const rawQuestions = parseJson(
    parsed.questions ?? (parsed.question ? [parsed] : []),
  );
  const list = Array.isArray(rawQuestions) ? rawQuestions : [];
  return list
    .map(normalizeQuestion)
    .filter((question): question is AskQuestion => question !== null);
}

/** Questions carried by an ask-user HITL pause (empty for approvals). */
export function extractQuestions(actions: readonly HitlActionRequest[]): AskQuestion[] {
  const out: AskQuestion[] = [];
  for (const action of actions) {
    if (!ASK_TOOL_NAMES.has(action.name)) {
      continue;
    }
    out.push(...questionsFromArgs(action.args));
  }
  return out;
}

export function isAskRequest(actions: readonly HitlActionRequest[]): boolean {
  return actions.some((action) => ASK_TOOL_NAMES.has(action.name));
}

function prettyArgs(args: unknown): string {
  if (args === undefined || args === null || args === '') {
    return '';
  }
  try {
    const rendered =
      typeof args === 'string' ? args : JSON.stringify(args, null, 2);
    return rendered && rendered !== '{}' && rendered !== 'null'
      ? rendered.slice(0, 2000)
      : '';
  } catch {
    return String(args).slice(0, 2000);
  }
}

/** Human-facing summary + expandable detail for the pending card. */
export function summarizeHitl(
  actions: readonly HitlActionRequest[],
  questions: readonly AskQuestion[],
  fallback: string,
): { summary: string; detail?: string } {
  if (questions.length > 0) {
    return {
      summary:
        questions.length === 1
          ? questions[0].question
          : `需要回答 ${questions.length} 个问题`,
      detail: questions.map((question) => question.question).join('\n'),
    };
  }
  const first = actions[0];
  if (!first) {
    return { summary: fallback };
  }
  const summary =
    first.description ||
    (actions.length > 1 ? `${first.name} 等 ${actions.length} 个操作` : first.name) ||
    fallback;
  const detailParts = actions.map((action) => {
    const args = prettyArgs(action.args);
    return args ? `${action.name}\n${args}` : action.name;
  });
  return { summary, detail: detailParts.join('\n\n') };
}

/** Parse a live `hitl_required.request` or a history `hitl_pending` payload. */
export function parseHitlRequest(
  raw: unknown,
  fallbackSummary = '需要确认',
): HitlRequestData | null {
  const request = normalizeHitlRequest(raw);
  const rawActions = Array.isArray(request.action_requests)
    ? request.action_requests
    : [];
  const actions = rawActions
    .map(normalizeAction)
    .filter((action): action is HitlActionRequest => action !== null);
  if (actions.length === 0) {
    return null;
  }
  const reviewConfigs = normalizeReviewConfigs(request.review_configs);
  const questions = extractQuestions(actions);
  const { summary, detail } = summarizeHitl(actions, questions, fallbackSummary);
  return {
    pendingId: text(request.pending_id),
    actions,
    reviewConfigs,
    questions,
    summary,
    ...(detail ? { detail } : {}),
  };
}

/** Parse a persisted `entry.hitl` record (already-approved/rejected card). */
export function parseHistoryHitl(raw: unknown): HitlHistoryRecord | null {
  const record = asRecord(raw);
  if (!record) {
    return null;
  }
  const request = parseHitlRequest(record, '已处理确认');
  if (!request) {
    return null;
  }
  const status =
    record.status === 'approved' || record.status === 'rejected'
      ? record.status
      : 'pending';
  const resolution =
    record.resolution === 'approve' ||
    record.resolution === 'allow_tool' ||
    record.resolution === 'allow_all'
      ? record.resolution
      : undefined;
  const message = text(record.message);
  return {
    ...request,
    status,
    ...(resolution ? { resolution } : {}),
    ...(message ? { message } : {}),
  };
}

export function uniqueToolNames(
  actions: readonly HitlActionRequest[],
): string[] {
  return [...new Set(actions.map((action) => action.name).filter(Boolean))];
}

/** Decisions a tool's interrupt allows; defaults match the server. */
export function allowedDecisionsFor(
  reviewConfigs: readonly HitlReviewConfig[],
  actionName: string,
): Set<string> {
  const config = reviewConfigs.find((item) => item.action_name === actionName);
  if (!config || config.allowed_decisions.length === 0) {
    return new Set(['approve', 'reject']);
  }
  return new Set(config.allowed_decisions);
}

export function canApprove(
  actions: readonly HitlActionRequest[],
  reviewConfigs: readonly HitlReviewConfig[],
): boolean {
  return actions.every((action) =>
    allowedDecisionsFor(reviewConfigs, action.name).has('approve'),
  );
}

export function canReject(
  actions: readonly HitlActionRequest[],
  reviewConfigs: readonly HitlReviewConfig[],
): boolean {
  return actions.every((action) =>
    allowedDecisionsFor(reviewConfigs, action.name).has('reject'),
  );
}

/** Build the decisions (+ optional session policy) for one approval choice. */
export function buildApprovalDecisions(
  actions: readonly HitlActionRequest[],
  choice: HitlApprovalChoice,
  message = 'Rejected by user',
): { decisions: HitlDecision[]; policy?: HitlPolicy } {
  if (choice === 'reject') {
    return {
      decisions: actions.map(() => ({ type: 'reject', message })),
    };
  }
  const decisions: HitlDecision[] = actions.map(() => ({ type: 'approve' }));
  if (choice === 'allow_all') {
    return { decisions, policy: { mode: 'allow_all' } };
  }
  if (choice === 'allow_tool') {
    return {
      decisions,
      policy: { mode: 'allow_tools', tools: uniqueToolNames(actions) },
    };
  }
  return { decisions };
}

/** One `respond` decision per paused action (ask_user_question). */
export function buildRespondDecisions(
  actions: readonly HitlActionRequest[],
  message: string,
): HitlDecision[] {
  return actions.map(() => ({ type: 'respond', message }));
}

export interface AskAnswer {
  picked: string[];
  other: string;
}

export function emptyAskAnswers(
  questions: readonly AskQuestion[],
): AskAnswer[] {
  return questions.map(() => ({ picked: [], other: '' }));
}

/** Display text for one question, or null when unanswered. */
export function askAnswerText(
  question: AskQuestion,
  answer: AskAnswer,
): string | null {
  const labels = answer.picked.filter((label) => label !== ASK_OTHER);
  const wantsOther =
    answer.picked.includes(ASK_OTHER) || !question.options?.length;
  const other = answer.other.trim();
  if (wantsOther && other) {
    labels.push(other);
  }
  if (labels.length === 0) {
    return null;
  }
  return labels.join('; ');
}

/** Compose the single reply message the server forwards to the agent. */
export function composeAskMessage(
  questions: readonly AskQuestion[],
  answers: readonly AskAnswer[],
): string {
  return questions
    .map((question, index) => {
      const answer = askAnswerText(question, answers[index] ?? {
        picked: [],
        other: '',
      });
      const head = question.header?.trim() || question.question;
      return `${head}: ${answer ?? '—'}`;
    })
    .join('\n');
}

export function allQuestionsAnswered(
  questions: readonly AskQuestion[],
  answers: readonly AskAnswer[],
): boolean {
  return questions.every(
    (question, index) =>
      askAnswerText(question, answers[index] ?? { picked: [], other: '' }) !==
      null,
  );
}
