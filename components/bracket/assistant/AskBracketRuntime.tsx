"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback } from "react";
import { useGroupContext } from "@/components/providers/GroupProvider";
import { AskBracketProvider } from "./AskBracketProvider";

export default function AskBracketRuntime({ children }: { children: React.ReactNode }) {
  const { groupContext, isSwitchingGroup } = useGroupContext();
  const pathname = usePathname();
  const router = useRouter();
  const navigate = useCallback((href: string) => router.push(href), [router]);
  const groupId = !isSwitchingGroup ? groupContext?.group.id : undefined;
  const membershipId = !isSwitchingGroup ? groupContext?.membership.id : undefined;
  const explicitContest = pathname.match(/^\/bracket-challenge\/([^/]+)/)?.[1];
  return <AskBracketProvider activeGroupId={groupId} identityScope={membershipId} expectedContestId={explicitContest} onLink={navigate}>
    {children}
  </AskBracketProvider>;
}
