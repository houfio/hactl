import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../../active.ts';
import { printJson, type HactlContext } from '../../context.ts';
import { NotFoundError } from '../../errors.ts';
import { withHa } from '../../ha.ts';
import {
  assertNotRecoveryMode,
  listDashboards,
  type DashboardSummary
} from '../../kinds/dashboard.ts';
import { adapters } from '../../kinds/index.ts';
import { compact } from '../../resources.ts';
import { checkListFlags, listFlags, type ListFlags } from './read.ts';

export const dashboardsCommand = buildCommand<ListFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List named dashboards, or show one dashboard body',
    fullDescription: `List named dashboards, or show one dashboard body

Without a URL path, prints a JSON array of named dashboards sorted by "id" (the URL
path): { "id", "title", "mode" } where "mode" is "storage" or "yaml", or [] if none
exist.

--limit caps the sorted list. --count prints {"count": n}. Neither works with a URL
path, and they cannot be combined.

With a URL path, resolves that exact path in Home Assistant's dashboard list and fails
with not_found if absent. The default dashboard is not in that list and is never
targeted. For a listed dashboard, prints { "id", "mode", "hash", "title", "icon",
"sidebar", "requireAdmin", "config" }: everything after "hash" is exactly the file
\`hactl apply dashboard <url-path> --file\` accepts — "config" is the saved body
(a mapping, or a raw string if HA stored one), omitted when no body is saved. "hash"
is the SHA-256 of that file form's canonical JSON — the value "verified" hashes in
apply. Unset fields are left out. Any other read error fails.

In Home Assistant's recovery mode, reading a body fails with ha_error because HA
hides stored bodies. YAML-mode dashboards are readable here but cannot be edited with
\`hactl apply dashboard\`.

Pass "hash" as --if-hash <sha256> to \`hactl apply dashboard <url-path>\`.

Review the output before sharing it.

  hactl get dashboards
  hactl get dashboards --limit 5
  hactl get dashboards energy-overview`
  },
  parameters: {
    flags: { ...listFlags },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Dashboard URL path from `hactl get dashboards`',
          placeholder: 'url-path',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, urlPath) {
    checkListFlags(flags, urlPath);
    const active = await resolveActiveContext(this);
    await withHa(
      this,
      async ({ session }) => {
        const value = await (async () => {
          if (urlPath === undefined) {
            await assertNotRecoveryMode(session);
            const dashboards = await listDashboards(session);
            if (flags.count === true) {
              return { count: dashboards.length };
            }
            const items = dashboards.map((dashboard) =>
              compact({ id: dashboard.id, title: dashboard.title, mode: dashboard.mode })
            );
            return flags.limit === undefined ? items : items.slice(0, flags.limit);
          }
          const live = await adapters.dashboard.read({ context: this, active, session }, urlPath);
          if (live.absent) {
            throw new NotFoundError(
              `dashboard "${urlPath}" does not exist`,
              'Run `hactl get dashboards` to list named dashboards. The default dashboard is not managed by hactl.'
            );
          }
          const { mode } = live.raw as { mode: DashboardSummary['mode'] };
          return compact({
            id: urlPath,
            mode,
            hash: live.hash,
            ...(live.form as Record<string, unknown>)
          });
        })();
        printJson(this, value);
      },
      active
    );
  }
});
