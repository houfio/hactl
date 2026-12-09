import { buildCommand } from '@stricli/core';
import { configHash } from '../../config-store.ts';
import { printJson, type HactlContext } from '../../context.ts';
import {
  assertNotRecoveryMode,
  findDashboard,
  listDashboards,
  metaOf,
  readDashboardBody,
  redactDashboardBody
} from '../../dashboards.ts';
import { withHa } from '../../ha.ts';
import { redactData } from '../../redact.ts';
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
targeted. For a listed dashboard, prints { "id", "title", "icon", "sidebar",
"requireAdmin", "mode", "hash", "config" }: "icon" is omitted when unset, "hash" is
the SHA-256 of the canonical JSON of { "meta": { title, icon, sidebar, requireAdmin },
"body" } — the value "verified" hashes in apply and rollback — and "config" the
redacted body (a mapping, or a raw string if HA stored one). If HA confirms a storage
dashboard has no saved body, prints "bodyAbsent": true instead of "config" and the
hash covers a null body. Any other read error fails.

In Home Assistant's recovery mode, reading a body fails with ha_error because HA
hides stored bodies. YAML-mode dashboards are readable here but cannot be edited with
\`hactl apply dashboard\`.

Pass "hash" as --if-hash <sha256> (or --if-absent when "bodyAbsent" is true) to
\`hactl apply dashboard <url-path>\`.

Recognizable secrets print as REDACTED. Others may not, so review the output
before sharing it.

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
    await withHa(this, async ({ session, token }) => {
      const value = await (async () => {
        if (urlPath === undefined) {
          await assertNotRecoveryMode(session, token);
          const dashboards = await listDashboards(session, token);
          if (flags.count === true) {
            return { count: dashboards.length };
          }
          const items = dashboards.map((dashboard) =>
            compact({ id: dashboard.id, title: dashboard.title, mode: dashboard.mode })
          );
          return flags.limit === undefined ? items : items.slice(0, flags.limit);
        }
        await assertNotRecoveryMode(session, token);
        const dashboard = await findDashboard(session, token, urlPath);
        const body = await readDashboardBody(session, token, dashboard, false);
        const meta = metaOf(dashboard);
        const data = { meta, body: body.absent ? null : body.body };
        if (body.absent) {
          return compact({
            id: dashboard.id,
            title: dashboard.title,
            icon: dashboard.icon,
            sidebar: meta.sidebar,
            requireAdmin: meta.requireAdmin,
            mode: dashboard.mode,
            hash: configHash(data),
            bodyAbsent: true
          });
        }
        return compact({
          id: dashboard.id,
          title: dashboard.title,
          icon: dashboard.icon,
          sidebar: meta.sidebar,
          requireAdmin: meta.requireAdmin,
          mode: dashboard.mode,
          hash: configHash(data),
          config: redactDashboardBody(body.body, token)
        });
      })();
      printJson(this, redactData(value, token));
    });
  }
});
