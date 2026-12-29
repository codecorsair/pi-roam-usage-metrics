import { defineFacet, until } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { SessionUsage } from "./contract.ts";
import { countsOf, track, withModelLedger } from "./model.ts";

type Durable = import("@earendil-works/pi-roam/v1/worker/harness").OpenHarness["durable"];
type ScanCursor = Parameters<Parameters<Parameters<Durable["commit"]>[0]>[0]["scanConversations"]>[2];

const SESSION_ENTRY_LIMIT = 20_000;
const CONVERSATION_LIMIT = 256;
const PAGE = 100;

export default defineFacet((host) => {
  host.serve(SessionUsage, (_params, _principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    return {
      summarize: async ({ range, now }, ctx) => {
        const { durable } = (await until(harness, (open) => open !== undefined, ctx))!;
        const aggregate = track(range, now);
        let entries = 0;
        let conversations = 0;
        let limited = false;
        // Scan actual conversations (including subagents), not just the ones open in the UI.
        const list = (cursor?: ScanCursor) =>
          durable.commit((tx) => tx.scanConversations({ order: "descending" }, PAGE, cursor), ctx);
        let page = await list();
        outer: for (;;) {
          for (const { id, parent } of page.items) {
            if (++conversations > CONVERSATION_LIMIT) { limited = true; break outer; }
            const conversation = await durable.conversation(id, ctx);
            if (!conversation) { limited = true; continue; }
            const query = { order: "descending", ...(parent && { minEntryId: (parent.at + 1) as typeof parent.at }) } as const;
            let history = await conversation.entries(query, PAGE, undefined, ctx);
            for (;;) {
              for (const entry of history.items) {
                if (++entries > SESSION_ENTRY_LIMIT) { limited = true; break outer; }
                // Forks share ancestry. Only the originating conversation pays for a stored response.
                if (entry.conversationId !== id) continue;
                for (const message of entry.model ?? []) {
                  if (message.role === "assistant") aggregate.record(message.timestamp, countsOf(message.usage), message.provider, message.model);
                }
              }
              if (!history.next) break;
              history = await conversation.entries(query, PAGE, history.next, ctx);
            }
          }
          if (!page.next) break;
          page = await list(page.next);
        }
        const report = aggregate.report(limited);
        return range === "All time" ? withModelLedger(report, (await durable.usage(ctx)).models) : report;
      },
    };
  }, { admit: admitBySessionAccess(SessionUsage) });
});
