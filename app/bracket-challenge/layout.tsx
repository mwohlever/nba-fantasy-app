import { assistantConfig } from "@/lib/bracket/assistant/config";
import "@/components/bracket/assistant/ask-bracket.css";
import AskBracketRuntime from "@/components/bracket/assistant/AskBracketRuntime";

export default function BracketChallengeLayout({ children }: { children: React.ReactNode }) {
  if (!assistantConfig(process.env)) return children;
  return <AskBracketRuntime>{children}</AskBracketRuntime>;
}
