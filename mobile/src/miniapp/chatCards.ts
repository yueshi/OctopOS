import type { ChatTurn } from "../core/chat/turn-reducer";
import { parseAppCard, type AppCardData } from "./appCard";

/**
 * A chat turn plus the app-card annotations to render in it.
 *
 * Item indexes not present in `appCards` render as regular tool blocks. This
 * is how duplicate cards are folded: the transcript keeps every tool result,
 * but only one card per conversation turn is promoted to the card UI.
 */
export type PresentedTurn = ChatTurn & {
  appCards?: ReadonlyMap<number, AppCardData>;
};

const APP_WRITE_TOOL = "app_write_html";

interface TurnCard {
  itemIndex: number;
  appId: string;
  toolName: string;
  data: AppCardData;
}

interface Candidate extends TurnCard {
  turnIndex: number;
}

// Chat turns are immutable; cache the parsed cards per turn object so live
// token updates only re-parse the turn that actually changed.
const cardsByTurn = new WeakMap<ChatTurn, readonly TurnCard[]>();

function cardsFor(turn: ChatTurn): readonly TurnCard[] {
  const cached = cardsByTurn.get(turn);
  if (cached) {
    return cached;
  }
  const cards: TurnCard[] = [];
  if (turn.kind === "assistant" && turn.timeline) {
    turn.timeline.forEach((item, itemIndex) => {
      if (item.kind !== "tool" || !item.result) {
        return;
      }
      const data = parseAppCard(item.result);
      if (!data) {
        return;
      }
      cards.push({
        itemIndex,
        appId: data.app_id,
        toolName: item.rawName ?? item.name,
        data,
      });
    });
  }
  cardsByTurn.set(turn, cards);
  return cards;
}

/**
 * At most one MiniApp card per conversation turn (the desktop rule).
 *
 * A turn is the span between user messages. The first explicit card wins;
 * `app_write_html` cards are folded when an explicit card exists; later cards
 * for the same app only refresh the kept card's snapshot (name / rows /
 * preview), and later cards for other apps stay folded in the tool list.
 */
export function annotateAppCards(turns: readonly ChatTurn[]): PresentedTurn[] {
  const annotations = new Map<number, Map<number, AppCardData>>();
  let group: Candidate[] = [];

  const annotate = (candidate: Candidate, data: AppCardData) => {
    let items = annotations.get(candidate.turnIndex);
    if (!items) {
      items = new Map();
      annotations.set(candidate.turnIndex, items);
    }
    items.set(candidate.itemIndex, data);
  };

  const flush = () => {
    if (group.length === 0) {
      return;
    }
    const hasExplicit = group.some(
      (candidate) => candidate.toolName !== APP_WRITE_TOOL,
    );
    let kept: Candidate | null = null;
    for (const candidate of group) {
      if (candidate.toolName === APP_WRITE_TOOL && hasExplicit) {
        continue;
      }
      if (!kept) {
        kept = candidate;
        annotate(kept, candidate.data);
        continue;
      }
      if (kept.appId === candidate.appId) {
        // Same app mentioned again: refresh the visible snapshot in place.
        annotate(kept, candidate.data);
      }
      // Anything else stays folded as a normal tool block.
    }
    group = [];
  };

  turns.forEach((turn, turnIndex) => {
    if (turn.kind === "user") {
      flush();
      return;
    }
    for (const card of cardsFor(turn)) {
      group.push({ ...card, turnIndex });
    }
  });
  flush();

  return turns.map((turn, turnIndex) => {
    const items = annotations.get(turnIndex);
    return items ? { ...turn, appCards: items } : turn;
  });
}
