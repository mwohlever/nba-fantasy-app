export type AssistantPage = "home" | "bracket" | "standings" | "live" | "insights" | "game";
export type AssistantSelection = { entryId?: number; entrantId?: string; bracketNumber?: number; game?: string };
export type AssistantPageContext = {
  groupId: string; contestId: string; page: AssistantPage; selection: AssistantSelection;
};
export type AssistantPanelContext = {
  groupId: string; contestId: string; privacyKey: string; groupName: string; competitionName: string;
  viewedName: string | null; viewedIsOwner: boolean; ownCount: number; hasOthers: boolean;
  scope: "frozen_group" | "authorized_personal" | "snapshots_pending"; exact: boolean; probabilities: boolean; history: boolean;
  hasOfficialResults: boolean; hasUpcoming: boolean; gameLabel: string | null; gameFinal: boolean;
};
export type AssistantReply = {
  status: "answer" | "clarification" | "unsupported";
  answer: string; continuation?: string; privacyKey?: string;
  links: { href: string; label: string }[];
};
export function assistantSuggestions(page: AssistantPage, context: AssistantPanelContext) {
  if (context.scope === "snapshots_pending") return [];
  const group = context.scope === "frozen_group";
  const own = context.ownCount > 0;
  const viewed = context.viewedName ? context.viewedIsOwner ? "my" : "this" : "my";
  const options: string[] = [];
  if (page === "game" && context.gameLabel) {
    if (group) options.push("Who picked each team?");
    else if (own) options.push("Who did I pick?");
    if (context.gameFinal) {
      if (own) options.push("What did this result mean for me?");
      if (group && context.history) options.push("Who benefited most from the last result?");
    } else {
      if (own || context.viewedName) options.push("Who should I root for in this game?");
      if (group && context.probabilities) options.push("Who benefits most from each result?");
      if (own && context.probabilities) options.push("What if either team wins?");
    }
  } else {
    const otherViewed = context.viewedName && !context.viewedIsOwner && page !== "standings" && page !== "home";
    if (context.exact && context.hasUpcoming && (own || otherViewed)) options.push(otherViewed ? "Can this bracket still win?" : "Can I still win?");
    if (context.probabilities && context.hasUpcoming && (own || otherViewed)) options.push(otherViewed ? "What are this bracket’s chances of finishing in the Top 3?" : "What are my chances of finishing in the Top 3?");
    if (!context.hasUpcoming && group && context.hasOfficialResults) options.push("Who won the competition?");
    if (page === "bracket" && context.viewedName) options.push(`Who wins the championship in ${viewed} bracket?`);
    if (context.hasUpcoming && own) options.push("Which remaining game matters most to me?");
    if (page === "insights" && context.history && context.hasOfficialResults) options.unshift("Who benefited most from the last result?");
    if (group && context.exact && own && context.hasUpcoming) options.push("What needs to happen for me to win?");
    if (group) options.push("Who has each team winning the championship?");
    else if (own) options.push("Who did I pick to win the championship?");
  }
  return [...new Set(options)].slice(0, 4);
}
